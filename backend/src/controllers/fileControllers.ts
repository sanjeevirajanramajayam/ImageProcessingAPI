import crypto from "node:crypto";
import { Readable } from "node:stream";
import { Upload } from "@aws-sdk/lib-storage";
import s3, { publicS3, ensureBucketExists } from "../config/s3Client";
import { prisma } from "../lib/prisma";
import {
  getRandomImageName,
  applyTransformations,
  createTransformStream,
  generateHash,
  TransformValidationError,
} from "../utils/utils";
import { signTransformQuery } from "../utils/transformSigning";
import { enqueueTransformJob, transformQueue } from "../queues/transformQueue";
import { sendError, logError } from "../utils/errorHandler";
import {
  PutObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  CopyObjectCommand,
  DeleteObjectCommand,
  ListObjectsV2Command,
  DeleteObjectsCommand,
} from "@aws-sdk/client-s3";
import { Request, Response } from "express";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import sharp from "sharp";
import { redisClient } from "../config/redisClient";
import {
  ConfirmUploadRequestDto,
  DeleteImageResponseDto,
  ImageIdParamDto,
  PaginationQueryDto,
  PresignedUploadRequestDto,
  PresignedUploadResponseDto,
  TransformImageQueryDto,
  UploadImagesResponseDto,
  toImageDetailResponseDto,
  toImageWithUrlDto,
  toPaginatedImagesResponseDto,
  toUploadedImageDto,
} from "../dtos";
import {
  confirmUploadSchema,
  imageIdParamSchema,
  paginationQuerySchema,
  presignedUploadSchema,
  transformQuerySchema,
} from "../schemas";

const bucketName = process.env.BUCKET_NAME!;
const inFlightTransforms = new Map<string, Promise<string>>();

/**
 * Adds random jitter to Redis TTLs so keys cached together do not expire simultaneously.
 */
function withTtlJitter(baseSeconds: number, maxJitterSeconds = 120): number {
  return baseSeconds + Math.floor(Math.random() * (maxJitterSeconds + 1));
}

function signPublicS3Url(
  command: PutObjectCommand | GetObjectCommand,
  expiresIn = 3600,
): Promise<string> {
  return getSignedUrl(
    publicS3 as unknown as Parameters<typeof getSignedUrl>[0],
    command as unknown as Parameters<typeof getSignedUrl>[1],
    { expiresIn },
  );
}

const REDIS_UNLOCK_SCRIPT = `
  if redis.call("get", KEYS[1]) == ARGV[1] then
    return redis.call("del", KEYS[1])
  else
    return 0
  end
`;

/**
 * Coordinates cache-miss work across multiple server instances using a Redis `SET NX EX` lock
 * with a Lua ownership check on release.
 */
export async function runWithRedisLock(
  cacheKey: string,
  computeAndCacheUrl: () => Promise<string>,
  options: { lockTtlSeconds?: number; maxWaitMs?: number; pollBaseMs?: number } = {},
): Promise<string> {
  const lockTtlSeconds = options.lockTtlSeconds ?? 15;
  const maxWaitMs = options.maxWaitMs ?? 20_000;
  const pollBaseMs = options.pollBaseMs ?? 50;
  const lockKey = `lock:${cacheKey}`;
  const token = crypto.randomUUID();
  const deadline = Date.now() + maxWaitMs;

  while (Date.now() < deadline) {
    const acquired = await redisClient.set(lockKey, token, {
      NX: true,
      EX: lockTtlSeconds,
    });

    if (acquired === "OK") {
      try {
        const cached = await redisClient.get(cacheKey);
        if (cached != null) {
          return cached;
        }
        return await computeAndCacheUrl();
      } finally {
        await redisClient
          .eval(REDIS_UNLOCK_SCRIPT, {
            keys: [lockKey],
            arguments: [token],
          })
          .catch(() => {});
      }
    }

    const jitterMs = pollBaseMs + Math.floor(Math.random() * pollBaseMs);
    await new Promise((resolve) => setTimeout(resolve, jitterMs));

    const cached = await redisClient.get(cacheKey);
    if (cached != null) {
      return cached;
    }
  }

  return computeAndCacheUrl();
}

/**
 * Deduplicates concurrent cache-miss work for the same `cacheKey` (single-flight coalescing)
 * so a cache stampede triggers at most one S3/Sharp/rembg pipeline per key.
 */
export async function coalesceTransform(
  cacheKey: string,
  computeUrl: () => Promise<string>,
): Promise<string> {
  const existing = inFlightTransforms.get(cacheKey);
  if (existing) {
    return existing;
  }

  const promise = computeUrl().finally(() => {
    inFlightTransforms.delete(cacheKey);
  });
  inFlightTransforms.set(cacheKey, promise);
  return promise;
}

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

const PRESIGNED_UPLOAD_TTL_SECONDS = 300;
const MAX_DIRECT_UPLOAD_BYTES = 15 * 1024 * 1024;

export const requestPresignedUploadUrl = async (req: Request, res: Response) => {
  try {
    const { contentType, sizeBytes } =
      (res.locals.validated?.body as PresignedUploadRequestDto | undefined) ??
      presignedUploadSchema.parse(req.body ?? {});

    await ensureBucketExists();

    const imageKey = `quarantine/${getRandomImageName()}`;
    const putCommand = new PutObjectCommand({
      Bucket: bucketName,
      Key: imageKey,
      ContentType: contentType,
      ContentLength: sizeBytes,
    });

    const uploadUrl = await signPublicS3Url(putCommand, PRESIGNED_UPLOAD_TTL_SECONDS);

    const responseDto: PresignedUploadResponseDto = {
      uploadUrl,
      imageKey,
      expiresIn: PRESIGNED_UPLOAD_TTL_SECONDS,
    };
    return res.status(200).json(responseDto);
  } catch (err) {
    logError("Presigned upload URL", err);
    return sendError(res, 500, "PRESIGN_UPLOAD_FAILED", "Failed to generate upload URL");
  }
};

export const confirmDirectUpload = async (req: Request, res: Response) => {
  try {
    const { imageKey } =
      (res.locals.validated?.body as ConfirmUploadRequestDto | undefined) ??
      confirmUploadSchema.parse(req.body ?? {});

    const foundUser = await prisma.user.findFirst({
      where: { email: req.user!.email },
    });
    if (!foundUser) {
      return sendError(res, 404, "USER_NOT_FOUND", "User not found");
    }

    let headResult;
    try {
      headResult = await s3.send(
        new HeadObjectCommand({ Bucket: bucketName, Key: imageKey }),
      );
    } catch {
      return sendError(res, 404, "UPLOAD_NOT_FOUND", "Uploaded object not found in storage");
    }

    if ((headResult.ContentLength ?? 0) > MAX_DIRECT_UPLOAD_BYTES) {
      await s3.send(new DeleteObjectCommand({ Bucket: bucketName, Key: imageKey })).catch(() => {});
      return sendError(res, 400, "FILE_TOO_LARGE", "Uploaded file exceeds 15 MB limit");
    }

    // [WHY]: Direct-to-S3 uploads bypass Express/Multer, so an attacker could upload spoofed bytes
    //        (e.g. evil.html with image/jpeg Content-Type). Inspecting the first 64 KB via Sharp
    //        verifies real image magic bytes before registering the object in MySQL.
    try {
      const obj = await s3.send(
        new GetObjectCommand({
          Bucket: bucketName,
          Key: imageKey,
          Range: "bytes=0-65535",
        }),
      );
      const headerBytes = obj.Body ? Buffer.from(await obj.Body.transformToByteArray()) : Buffer.alloc(0);
      const metadata = await sharp(headerBytes).metadata();
      if (!metadata.format || !ALLOWED_IMAGE_FORMATS.has(metadata.format)) {
        throw new Error(`Unsupported image format: ${metadata.format ?? "unknown"}`);
      }
    } catch (err) {
      logError("Direct upload validation", err);
      await s3.send(new DeleteObjectCommand({ Bucket: bucketName, Key: imageKey })).catch(() => {});
      return sendError(
        res,
        400,
        "INVALID_IMAGE",
        "Uploaded file is not a valid JPEG, PNG, WEBP, or GIF image",
      );
    }

    let finalKey = imageKey;
    if (imageKey.startsWith("quarantine/")) {
      finalKey = `image/${imageKey.slice("quarantine/".length)}`;
      await s3.send(
        new CopyObjectCommand({
          Bucket: bucketName,
          CopySource: `${bucketName}/${imageKey}`,
          Key: finalKey,
        }),
      );
      await s3.send(new DeleteObjectCommand({ Bucket: bucketName, Key: imageKey })).catch(() => {});
    }

    const created = await prisma.images.create({
      data: { image_id: finalKey, user_id: foundUser.id },
    });

    await redisClient.incr(`galleryCacheVersion:${foundUser.id}`);

    const responseBody: UploadImagesResponseDto = {
      uploadedFiles: [toUploadedImageDto(created)],
      message: "Successfully uploaded 1 image(s)",
    };
    return res.status(201).json(responseBody);
  } catch (err) {
    logError("Confirm direct upload", err);
    return sendError(res, 500, "CONFIRM_UPLOAD_FAILED", "Failed to confirm upload");
  }
};

export const viewFiles = async (req: Request, res: Response) => {
  const foundUser = await prisma.user.findFirst({
    where: { email: req.user!.email },
  });

  if (!foundUser) {
    return sendError(res, 404, "USER_NOT_FOUND", "User not found");
  }

  const { page, limit } =
    (res.locals.validated?.query as PaginationQueryDto | undefined) ??
    paginationQuerySchema.parse(req.query);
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
      const url = await signPublicS3Url(command, 3600);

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
    EX: withTtlJitter(900),
  });

  return res.status(200).json(responseBody);
};

export const viewFile = async (req: Request, res: Response) => {
  const { id: image_id } =
    (res.locals.validated?.params as ImageIdParamDto | undefined) ??
    imageIdParamSchema.parse(req.params);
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
    const url = await signPublicS3Url(command, 3600);

    const responseDto = toImageDetailResponseDto(image, url);

    // Expire cache before the 3600s pre-signed URL expires
    await redisClient.set(cacheKey, JSON.stringify(responseDto), {
      EX: withTtlJitter(900),
    });

    return res.status(200).json(responseDto);
  } else {
    return sendError(res, 404, "IMAGE_NOT_FOUND", "Image not found");
  }
};

export const getTransformJobStatus = async (req: Request, res: Response) => {
  const jobId = String(req.params.jobId || "").trim();
  if (!jobId) {
    return sendError(res, 400, "INVALID_JOB_ID", "Invalid jobId");
  }

  const job = await transformQueue.getJob(jobId);
  if (!job) {
    return sendError(res, 404, "JOB_NOT_FOUND", "Transform job not found");
  }
  if (job.data.userId !== req.user!.id) {
    return sendError(res, 403, "FORBIDDEN_JOB_ACCESS", "You do not own this transform job");
  }

  const state = await job.getState();
  if (state === "completed") {
    return res.status(200).json({
      jobId: job.id,
      status: "completed",
      url: job.returnvalue?.url,
    });
  }

  if (state === "failed") {
    return res.status(200).json({
      jobId: job.id,
      status: "failed",
      error: job.failedReason || "Transform job failed",
    });
  }

  return res.status(200).json({
    jobId: job.id,
    status: state === "active" ? "processing" : "queued",
  });
};

export const signTransformUrl = async (req: Request, res: Response) => {
  const { id: imageId } =
    (res.locals.validated?.params as ImageIdParamDto | undefined) ??
    imageIdParamSchema.parse(req.params);
  const query =
    (res.locals.validated?.query as TransformImageQueryDto | undefined) ??
    transformQuerySchema.parse(req.query);

  const foundUser = await prisma.user.findFirst({
    where: { email: req.user!.email },
  });
  if (!foundUser) {
    return sendError(res, 404, "USER_NOT_FOUND", "User not found");
  }

  const ownedImage = await prisma.images.findFirst({
    where: { id: imageId, user_id: foundUser.id },
  });
  if (!ownedImage) {
    return sendError(res, 404, "IMAGE_NOT_FOUND", "Image not found");
  }

  const rawQuery: Record<string, string | number | boolean | undefined> = {
    w: query.w,
    h: query.h,
    crop_w: query.crop_w,
    crop_h: query.crop_h,
    crop_x: query.crop_x,
    crop_y: query.crop_y,
    rotate: query.rotate,
    format: query.format,
    gray: query.gray ? "true" : undefined,
    sepia: query.sepia ? "true" : undefined,
    remove_bg: query.remove_bg ? "true" : undefined,
  };

  const secret = process.env.TRANSFORM_SIGNING_SECRET;
  if (!secret) {
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(rawQuery)) {
      if (v !== undefined && v !== "") params.append(k, String(v));
    }
    const qs = params.toString();
    return res.status(200).json({
      signedPath: `/image/${imageId}/transform${qs ? `?${qs}` : ""}`,
    });
  }

  const { queryString } = signTransformQuery({
    imageId,
    query: rawQuery,
    expiresInSeconds: 3600,
    secret,
  });

  return res.status(200).json({
    signedPath: `/image/${imageId}/transform?${queryString}`,
  });
};

export const transformImage = async (req: Request, res: Response) => {
  try {
    const { id: imageId } =
      (res.locals.validated?.params as ImageIdParamDto | undefined) ??
      imageIdParamSchema.parse(req.params);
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
    } =
      (res.locals.validated?.query as TransformImageQueryDto | undefined) ??
      transformQuerySchema.parse(req.query);

    const transformations = {
      resize: w !== undefined || h !== undefined ? { width: w, height: h } : undefined,
      crop:
        crop_w !== undefined && crop_h !== undefined
          ? {
              width: crop_w,
              height: crop_h,
              x: crop_x ?? 0,
              y: crop_y ?? 0,
            }
          : undefined,
      rotate,
      format,
      filters: {
        grayscale: Boolean(gray),
        sepia: Boolean(sepia),
      },
      remove_bg: Boolean(remove_bg),
    };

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

    const url = await coalesceTransform(cacheKey, () =>
      runWithRedisLock(cacheKey, async () => {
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
          const existingUrl = await signPublicS3Url(command, 3600);

          await redisClient.set(cacheKey, existingUrl, { EX: withTtlJitter(3000, 300) });
          return existingUrl;
        } catch (err) {
          // Continue to Tier 3 transform generation on S3 HeadObject miss
        }

        if (transformations.remove_bg) {
          const job = await enqueueTransformJob({
            userId: requiredImage.user_id,
            imageId,
            imageKey: requiredImage.image_id,
            cacheKey,
            transformations,
          });
          return `__ASYNC_JOB__:${job.id!}`;
        }

        const command = new GetObjectCommand({
          Bucket: bucketName,
          Key: requiredImage.image_id,
        });

        const response = await s3.send(command);

        if (!response.Body) {
          throw new Error("Failed to fetch image");
        }

        if (!transformations.remove_bg && !transformations.crop && response.Body instanceof Readable) {
          const { transformStream, outputFormat } = createTransformStream(
            transformations,
            response.ContentType,
          );
          const bodyStream = response.Body.pipe(transformStream);

          const upload = new Upload({
            client: s3 as unknown as ConstructorParameters<typeof Upload>[0]["client"],
            params: {
              Bucket: bucketName,
              Key: cacheKey,
              Body: bodyStream,
              ContentType: `image/${outputFormat}`,
              CacheControl: "public, max-age=31536000, immutable",
            },
          });
          await upload.done();
        } else {
          const byteArray = await response.Body.transformToByteArray();
          const imageBuffer = Buffer.from(byteArray);

          const { finalBuffer, outputFormat } = await applyTransformations(
            imageBuffer,
            transformations,
          );

          await s3.send(
            new PutObjectCommand({
              Bucket: bucketName,
              Key: cacheKey,
              Body: finalBuffer,
              ContentType: `image/${outputFormat}`,
              CacheControl: "public, max-age=31536000, immutable",
            }),
          );
        }

        const cloudfrontUrl = process.env.CLOUDFRONT_URL?.replace(/\/+$/, "");
        if (cloudfrontUrl) {
          const cdnUrl = `${cloudfrontUrl}/${cacheKey}`;
          await redisClient.set(cacheKey, cdnUrl, { EX: withTtlJitter(3000, 300) });
          return cdnUrl;
        }

        const getCommand = new GetObjectCommand({
          Bucket: bucketName,
          Key: cacheKey,
        });
        const generatedUrl = await signPublicS3Url(getCommand, 3600);

        await redisClient.set(cacheKey, generatedUrl, { EX: withTtlJitter(3000, 300) });
        return generatedUrl;
      }),
    );

    if (typeof url === "string" && url.startsWith("__ASYNC_JOB__:")) {
      const jobId = url.slice("__ASYNC_JOB__:".length);
      const accept = String(req.headers.accept || "");
      const wantsImagePlaceholder =
        req.query.placeholder === "true" ||
        (accept.includes("image/") && !accept.includes("application/json"));

      if (wantsImagePlaceholder) {
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300" viewBox="0 0 400 300"><rect width="100%" height="100%" fill="#f3f4f6"/><text x="50%" y="50%" dominant-baseline="middle" text-anchor="middle" font-family="sans-serif" font-size="16" fill="#6b7280">Processing image...</text></svg>`;
        res.set({
          "Content-Type": "image/svg+xml",
          "Cache-Control": "no-store",
          "Retry-After": "3",
        });
        return res.status(202).send(svg);
      }

      return res.status(202).json({
        jobId,
        status: "processing",
        statusUrl: `/image/jobs/${encodeURIComponent(jobId)}`,
      });
    }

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
    const { id: imageId } =
      (res.locals.validated?.params as ImageIdParamDto | undefined) ??
      imageIdParamSchema.parse(req.params);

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
