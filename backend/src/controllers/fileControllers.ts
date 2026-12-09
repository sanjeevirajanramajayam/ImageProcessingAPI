import s3, { publicS3, ensureBucketExists } from "../config/s3Client";
import { prisma } from "../lib/prisma";
import {
  getRandomImageName,
  applyTransformations,
  generateHash,
  MAX_IMAGE_DIMENSION,
  TransformValidationError,
} from "../utils/utils";
import { sendError, logError } from "../utils/errorHandler";
import {
  PutObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  DeleteObjectCommand,
  ListObjectsV2Command,
  DeleteObjectsCommand,
} from "@aws-sdk/client-s3";
import { Request, Response } from "express";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import sharp from "sharp";
import { redisClient } from "../config/redisClient";
import {
  DeleteImageResponseDto,
  UploadImagesResponseDto,
  toImageDetailResponseDto,
  toImageWithUrlDto,
  toPaginatedImagesResponseDto,
  toUploadedImageDto,
} from "../dtos";

const bucketName = process.env.BUCKET_NAME!;
const DEFAULT_PAGE = 1;
const DEFAULT_LIMIT = 12;
const MAX_LIMIT = 48;

const parsePositiveInt = (value: unknown, fallback: number) => {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
};

const ALLOWED_IMAGE_FORMATS = new Set(["jpeg", "png", "webp", "gif"]);

export const uploadFiles = async (req: Request, res: Response) => {
  const files = req.files as Express.Multer.File[] | undefined;
  if (!files || files.length === 0) {
    return sendError(res, 400, "NO_FILES", "No files were provided");
  }

  const foundUser = await prisma.user.findFirst({
    where: { email: req.user!.email },
  });

  if (!foundUser) {
    return sendError(res, 404, "USER_NOT_FOUND", "User not found");
  }

  let validatedFiles: { file: Express.Multer.File; format: string }[];
  try {
    validatedFiles = await Promise.all(
      files.map(async (file) => {
        if (!file.buffer || file.buffer.length === 0) {
          throw new Error("Empty image file");
        }
        const metadata = await sharp(file.buffer).metadata();
        if (!metadata.format || !ALLOWED_IMAGE_FORMATS.has(metadata.format)) {
          throw new Error(`Unsupported image format: ${metadata.format ?? "unknown"}`);
        }
        return { file, format: metadata.format };
      }),
    );
  } catch (err) {
    logError("Upload validation", err);
    return sendError(
      res,
      400,
      "INVALID_IMAGE",
      "One or more uploaded files are not valid JPEG, PNG, WEBP, or GIF images",
    );
  }

  // [WHY]: If MinIO started after the server or a fresh volume has no bucket yet, ensure BUCKET_NAME
  //        exists before PutObjectCommand runs (fast O(1) no-op once verified or when using AWS S3).
  // [HOW]: Call deduplicated `ensureBucketExists()` prior to dispatching S3 PutObjectCommands.
  // [INVARIANTS/WHEN]: Bucket exists before any upload writes are attempted when S3_ENDPOINT is set.
  await ensureBucketExists();

  const uploadedFiles = await Promise.all(
    validatedFiles.map(async ({ file, format }) => {
      const ImageId = `image/${getRandomImageName()}`;

      const params = {
        Bucket: bucketName,
        Key: ImageId,
        Body: file.buffer,
        ContentType: `image/${format}`,
      };

      const command = new PutObjectCommand(params);
      await s3.send(command);

      return prisma.images.create({
        data: { image_id: ImageId, user_id: foundUser.id },
      });
    }),
  );

  await redisClient.incr(`galleryCacheVersion:${foundUser.id}`);

  const responseBody: UploadImagesResponseDto = {
    uploadedFiles: uploadedFiles.map(toUploadedImageDto),
    message: `Successfully uploaded ${uploadedFiles.length} image(s)`,
  };

  return res.status(200).json(responseBody);
};

export const viewFiles = async (req: Request, res: Response) => {
  const foundUser = await prisma.user.findFirst({
    where: { email: req.user!.email },
  });

  if (!foundUser) {
    return sendError(res, 404, "USER_NOT_FOUND", "User not found");
  }

  const page = parsePositiveInt(req.query.page, DEFAULT_PAGE);
  const limit = Math.min(
    parsePositiveInt(req.query.limit, DEFAULT_LIMIT),
    MAX_LIMIT,
  );
  const offset = (page - 1) * limit;
  const cacheVersion = Number(
    (await redisClient.get(`galleryCacheVersion:${foundUser.id}`)) ?? 0,
  );
  const cacheKey = `userImages:${foundUser.id}:v${cacheVersion}:page:${page}:limit:${limit}`;

  const cachedUserImages = await redisClient.get(cacheKey);
  if (cachedUserImages) {
    return res.status(200).json(JSON.parse(cachedUserImages));
  }

  const [totalImages, images] = await Promise.all([
    prisma.images.count({ where: { user_id: foundUser.id } }),
    prisma.images.findMany({
      where: { user_id: foundUser.id },
      orderBy: { id: "desc" },
      skip: offset,
      take: limit,
    }),
  ]);

  const userImages = await Promise.all(
    images.map(async (image) => {
      const getObjectParams = {
        Bucket: bucketName,
        Key: image.image_id,
        ResponseContentDisposition: "inline",
      };

      const command = new GetObjectCommand(getObjectParams);
      const url = await getSignedUrl(publicS3, command, { expiresIn: 3600 });

      return toImageWithUrlDto(image, url);
    }),
  );

  const responseBody = toPaginatedImagesResponseDto(
    userImages,
    page,
    limit,
    totalImages,
  );

  await redisClient.set(cacheKey, JSON.stringify(responseBody), {
    EX: 900,
  });

  return res.status(200).json(responseBody);
};

export const viewFile = async (req: Request, res: Response) => {
  const image_id = Number(req.params.id);

  if (!Number.isInteger(image_id) || image_id <= 0) {
    return sendError(res, 400, "INVALID_IMAGE_ID", "Invalid image ID format");
  }
  const foundUser = await prisma.user.findFirst({
    where: { email: req.user!.email },
  });

  if (!foundUser) {
    return sendError(res, 404, "USER_NOT_FOUND", "User not found");
  }

  const cacheKey = `userImage:${foundUser.id}:${image_id}`;
  const cachedImage = await redisClient.get(cacheKey);

  if (cachedImage) {
    return res.status(200).json(JSON.parse(cachedImage));
  }

  const image = await prisma.images.findFirst({
    where: { id: image_id, user_id: foundUser.id },
  });

  if (image) {
    const getObjectParams = {
      Bucket: bucketName,
      Key: image.image_id,
      ResponseContentDisposition: "inline",
    };

    const command = new GetObjectCommand(getObjectParams);
    const url = await getSignedUrl(publicS3, command, { expiresIn: 3600 });

    const responseDto = toImageDetailResponseDto(image, url);

    // Expire cache before the 3600s pre-signed URL expires
    await redisClient.set(cacheKey, JSON.stringify(responseDto), { EX: 900 });

    return res.status(200).json(responseDto);
  } else {
    return sendError(res, 404, "IMAGE_NOT_FOUND", "Image not found");
  }
};

export const transformImage = async (req: Request, res: Response) => {
  try {
    const {
      w,
      h,
      crop_w,
      crop_h,
      crop_x,
      crop_y,
      rotate,
      format,
      gray,
      sepia,
      remove_bg,
    } = req.query;

    const parsedW = w !== undefined ? Number(w) : undefined;
    const parsedH = h !== undefined ? Number(h) : undefined;

    // [WHY]: Reject oversized or non-integer resize dimensions before touching Redis, S3, or Sharp
    //        to prevent memory exhaustion (OOM DoS) and avoid caching invalid parameter keys.
    // [HOW]: Validate optional `w` and `h` against [1, MAX_IMAGE_DIMENSION] upfront.
    // [INVARIANTS/WHEN]: Any provided resize dimension is an integer in [1, 4096].
    if (
      (parsedW !== undefined &&
        (!Number.isInteger(parsedW) || parsedW < 1 || parsedW > MAX_IMAGE_DIMENSION)) ||
      (parsedH !== undefined &&
        (!Number.isInteger(parsedH) || parsedH < 1 || parsedH > MAX_IMAGE_DIMENSION))
    ) {
      return sendError(
        res,
        400,
        "INVALID_DIMENSIONS",
        `Width and height must be integers between 1 and ${MAX_IMAGE_DIMENSION}`,
      );
    }

    // [WHY]: Validate crop, rotate, and format syntax early so malformed queries return 400
    //        instead of throwing in Sharp or polluting S3/Redis cache keys.
    // [HOW]: Check positive integer crop width/height, non-negative integer x/y, finite rotate,
    //        and allowed output format strings.
    // [INVARIANTS/WHEN]: Partial crop_w without crop_h (or vice versa) or non-integer bounds fail fast with 400.
    const hasCropParams =
      crop_w !== undefined ||
      crop_h !== undefined ||
      crop_x !== undefined ||
      crop_y !== undefined;
    if (hasCropParams) {
      if (crop_w === undefined || crop_h === undefined) {
        return sendError(
          res,
          400,
          "INVALID_CROP_DIMENSIONS",
          "Both crop_w and crop_h are required when cropping",
        );
      }
      const cw = Number(crop_w);
      const ch = Number(crop_h);
      const cx = crop_x !== undefined ? Number(crop_x) : 0;
      const cy = crop_y !== undefined ? Number(crop_y) : 0;
      if (
        !Number.isInteger(cw) ||
        !Number.isInteger(ch) ||
        !Number.isInteger(cx) ||
        !Number.isInteger(cy) ||
        cw <= 0 ||
        ch <= 0 ||
        cx < 0 ||
        cy < 0
      ) {
        return sendError(
          res,
          400,
          "INVALID_CROP_DIMENSIONS",
          "Crop dimensions must be positive integers with non-negative x/y offsets",
        );
      }
    }

    if (rotate !== undefined && !Number.isFinite(Number(rotate))) {
      return sendError(res, 400, "INVALID_ROTATE", "Rotation angle must be a valid number");
    }

    if (
      format !== undefined &&
      !["jpeg", "jpg", "png", "webp"].includes(String(format).toLowerCase())
    ) {
      return sendError(
        res,
        400,
        "INVALID_FORMAT",
        "Format must be one of: jpeg, jpg, png, webp",
      );
    }

    const transformations = {
      resize: w || h ? { width: w, height: h } : undefined,
      crop:
        crop_w && crop_h
          ? {
              width: crop_w,
              height: crop_h,
              x: crop_x || 0,
              y: crop_y || 0,
            }
          : undefined,
      rotate: rotate,
      format: format,
      filters: {
        grayscale: gray === "true",
        sepia: sepia === "true",
      },
      remove_bg: remove_bg === "true",
    };

    const imageId = Number(req.params.id);

    if (!Number.isInteger(imageId) || imageId <= 0) {
      return sendError(res, 400, "INVALID_IMAGE_ID", "Invalid imageId");
    }

    const requiredImage = await prisma.images.findFirst({
      where: {
        id: imageId,
      },
    });

    if (!requiredImage) {
      return res.status(404).json({ error: "Image not found" });
    }

    const cacheKey = `image/${requiredImage.image_id.slice(6)}/${generateHash(requiredImage.image_id, transformations)}`;
    const getImageFromCache = await redisClient.get(cacheKey);
    
    if (getImageFromCache != null) {
      return res.redirect(getImageFromCache);
    }

    try {
      const headCommand = new HeadObjectCommand({
        Bucket: bucketName,
        Key: cacheKey,
      });
      await s3.send(headCommand);
      const command = new GetObjectCommand({
        Bucket: bucketName,
        Key: cacheKey,
        ResponseContentDisposition: "inline",
      });
      const url = await getSignedUrl(publicS3, command, { expiresIn: 3600 });
      
      await redisClient.set(cacheKey, url, { EX: 3600 });
      return res.redirect(url);
    } catch (err) {
      // Continue
    }

    const command = new GetObjectCommand({
      Bucket: bucketName,
      Key: requiredImage.image_id,
    });

    const response = await s3.send(command);

    if (!response.Body) {
      return res.status(500).json({ error: "Failed to fetch image" });
    }

    const byteArray = await response.Body.transformToByteArray();
    const imageBuffer = Buffer.from(byteArray);

    const { finalBuffer, outputFormat } = await applyTransformations(
      imageBuffer,
      transformations,
    );

    const putCommandParams = {
      Bucket: bucketName,
      Key: cacheKey,
      Body: finalBuffer,
      ContentType: `image/${outputFormat}`,
    };

    const putCommand = new PutObjectCommand(putCommandParams);
    await s3.send(putCommand);

    const getCommand = new GetObjectCommand({
      Bucket: bucketName,
      Key: cacheKey,
    });
    const url = await getSignedUrl(publicS3, getCommand, { expiresIn: 3600 });
    
    await redisClient.set(cacheKey, url, { EX: 3600 });

    return res.redirect(url);
  } catch (err) {
    // [WHY]: Domain validation failures (like crop dimensions exceeding actual image width/height)
    //        are client errors (HTTP 400), not unexpected server faults (HTTP 500).
    // [HOW]: Surface TransformValidationError with its 400 statusCode/code; log & return 500 otherwise.
    // [INVARIANTS/WHEN]: Only unexpected internal/S3/Sharp errors return 500.
    if (err instanceof TransformValidationError) {
      return sendError(res, err.statusCode, err.code, err.message);
    }
    logError("Transform", err);
    return sendError(res, 500, "TRANSFORM_FAILED", "Image processing failed");
  }
};

const S3_DELETE_BATCH_LIMIT = 1000;

/**
 * Deletes the original S3 object and every transformed variant stored under its prefix.
 */
async function deleteImageObjectsFromS3(imageKey: string): Promise<void> {
  // [WHY]: Transforms are persisted under `image/<id>/cache/<sha256>`, while the original lives at
  //        `image/<id>`. Deleting only `image/<id>` leaks unbounded transformed blobs in S3/MinIO.
  //        Crucially, in MinIO's directory-backed storage engine, a leaf object at `image/<id>`
  //        shadows its child prefix `image/<id>/*` during ListObjectsV2 until the leaf object itself
  //        is deleted (AWS S3 flat keyspaces list both, whereas MinIO returns 0 children first).
  // [HOW]: 1) Delete the original leaf key `imageKey` first via DeleteObjectCommand (idempotent).
  //        2) Paginate ListObjectsV2 under `${imageKey}/` (trailing slash prevents prefix collision).
  //        3) Batch-delete collected variant keys in chunks of 1000 (AWS S3 DeleteObjects limit).
  // [INVARIANTS/WHEN]: Runs only after image ownership is verified. Deleting `imageKey` first
  //                    guarantees variant discovery on both MinIO and AWS S3 across all pages.
  await s3.send(
    new DeleteObjectCommand({
      Bucket: bucketName,
      Key: imageKey,
    }),
  );

  const variantKeys: string[] = [];
  let continuationToken: string | undefined;

  do {
    const listResponse = await s3.send(
      new ListObjectsV2Command({
        Bucket: bucketName,
        Prefix: `${imageKey}/`,
        ContinuationToken: continuationToken,
      }),
    );

    if (listResponse.Contents) {
      for (const item of listResponse.Contents) {
        if (item.Key) {
          variantKeys.push(item.Key);
        }
      }
    }

    continuationToken = listResponse.IsTruncated
      ? listResponse.NextContinuationToken
      : undefined;
  } while (continuationToken);

  for (let i = 0; i < variantKeys.length; i += S3_DELETE_BATCH_LIMIT) {
    const batch = variantKeys.slice(i, i + S3_DELETE_BATCH_LIMIT);
    const deleteResult = await s3.send(
      new DeleteObjectsCommand({
        Bucket: bucketName,
        Delete: {
          Objects: batch.map((Key) => ({ Key })),
          Quiet: true,
        },
      }),
    );

    if (deleteResult.Errors && deleteResult.Errors.length > 0) {
      logError("S3 batch deletion partial errors", JSON.stringify(deleteResult.Errors));
    }
  }
}

/**
 * Invalidates per-image, transform-variant, and paginated gallery Redis caches for a deleted image.
 */
async function invalidateImageCaches(
  userId: number,
  imageId: number,
  imageKey: string,
): Promise<void> {
  // [WHY]: `transformImage` caches signed URLs at `image/<id>/cache/<sha256>` for up to 3600s,
  //        and `viewFile` caches at `userImage:<userId>:<imageId>` for 900s. Without removing them,
  //        deleted images remain resolvable via cached redirects/metadata until TTL expiry.
  // [HOW]: Use cursor-based `SCAN` (`scanIterator`, yielding string[] batches in redis v5) instead
  //        of O(N) blocking `KEYS` to delete all `${imageKey}/cache/*` entries, delete the
  //        single-image key, and increment `galleryCacheVersion:<userId>` to bust gallery pages.
  // [INVARIANTS/WHEN]: Must execute AFTER the MySQL record is deleted so concurrent readers
  //                    cannot re-populate Redis from a still-visible database row.
  await redisClient.del(`userImage:${userId}:${imageId}`);

  for await (const keys of redisClient.scanIterator({
    MATCH: `${imageKey}/cache/*`,
    COUNT: 100,
  })) {
    if (keys.length > 0) {
      await redisClient.del(keys);
    }
  }

  await redisClient.incr(`galleryCacheVersion:${userId}`);
}

export const deleteImage = async (req: Request, res: Response) => {
  try {
    const imageId = Number(req.params.id);

    // [WHY]: Guard against NaN, decimals, or non-positive IDs before touching DB/S3/Redis.
    // [HOW]: Enforce strict positive integer validation via Number.isInteger.
    // [INVARIANTS/WHEN]: Downstream queries receive a valid positive integer primary key.
    if (!Number.isInteger(imageId) || imageId <= 0) {
      return sendError(res, 400, "INVALID_IMAGE_ID", "Invalid imageId");
    }

    const foundUser = await prisma.user.findFirst({
      where: { email: req.user!.email },
    });

    if (!foundUser) {
      return sendError(res, 404, "USER_NOT_FOUND", "User not found");
    }

    // [WHY]: Ownership scope (`user_id: foundUser.id`) prevents IDOR deletion of another user's asset.
    // [HOW]: Fetch the image record scoped to both `id` and `user_id` prior to any side effects.
    // [INVARIANTS/WHEN]: Only the owning user's `image.image_id` prefix is ever passed to S3/Redis cleanup.
    const image = await prisma.images.findFirst({
      where: { id: imageId, user_id: foundUser.id },
    });

    if (!image) {
      return sendError(res, 404, "IMAGE_NOT_FOUND", "Image not found");
    }

    try {
      await deleteImageObjectsFromS3(image.image_id);
    } catch (s3Error) {
      // [WHY]: Keep DB/Redis deletion resilient if S3 is temporarily unreachable or objects were
      //        already removed manually, avoiding stuck "undeletable" records for the user.
      // [HOW]: Log the S3 failure with context and proceed to database + cache cleanup.
      // [INVARIANTS/WHEN]: S3 errors are always surfaced in server logs for operational follow-up.
      logError("S3 deletion", s3Error);
    }

    // [WHY]: Delete the database row before invalidating Redis so concurrent readers cannot
    //        re-populate caches from a still-visible row.
    // [HOW]: Delete the `Images` record by its primary key.
    // [INVARIANTS/WHEN]: Runs only after ownership is verified and S3 cleanup has been attempted.
    await prisma.images.delete({
      where: { id: imageId },
    });

    await invalidateImageCaches(foundUser.id, imageId, image.image_id);

    const responseDto: DeleteImageResponseDto = {
      message: "Image deleted successfully",
    };
    return res.status(200).json(responseDto);
  } catch (err) {
    logError("Delete", err);
    return sendError(res, 500, "DELETE_FAILED", "Failed to delete image");
  }
};
