import { z } from "zod";
import {
  AllowedUploadMimeType,
  ConfirmUploadRequestDto,
  ImageIdParamDto,
  PaginationQueryDto,
  PresignedUploadRequestDto,
  TransformImageQueryDto,
} from "../dtos";
import { MAX_IMAGE_DIMENSION } from "../utils/utils";

const ALLOWED_OUTPUT_FORMATS = ["jpeg", "jpg", "png", "webp"] as const;
const DEFAULT_PAGE = 1;
const DEFAULT_LIMIT = 12;
const MAX_LIMIT = 48;

function addCodedIssue(
  ctx: z.RefinementCtx,
  errorCode: string,
  message: string,
  path?: (string | number)[],
): void {
  ctx.addIssue({
    code: "custom",
    message,
    path,
    params: { errorCode },
  });
}

function parsePositiveIntWithFallback(value: unknown, fallback: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function parseOptionalIntField(
  raw: unknown,
): { provided: boolean; value?: number; valid: boolean } {
  if (raw === undefined) {
    return { provided: false, valid: true };
  }
  if (typeof raw === "string" && raw.trim() === "") {
    return { provided: true, valid: false };
  }
  const parsed = Number(raw);
  return {
    provided: true,
    value: parsed,
    valid: Number.isInteger(parsed),
  };
}

/**
 * Zod schema validating `:id` route parameters into a positive integer `ImageIdParamDto`.
 */
export const imageIdParamSchema: z.ZodType<ImageIdParamDto> = z.object({
  id: z.unknown().transform((raw, ctx) => {
    const parsed = Number(raw);
    if (!Number.isInteger(parsed) || parsed <= 0) {
      addCodedIssue(ctx, "INVALID_IMAGE_ID", "Invalid imageId");
      return z.NEVER;
    }
    return parsed;
  }),
});

/**
 * Zod schema normalizing `GET /image/get-user-images` pagination query params.
 */
export const paginationQuerySchema: z.ZodType<PaginationQueryDto> = z.object({
  page: z
    .unknown()
    .optional()
    .transform((val) => parsePositiveIntWithFallback(val, DEFAULT_PAGE)),
  limit: z
    .unknown()
    .optional()
    .transform((val) =>
      Math.min(parsePositiveIntWithFallback(val, DEFAULT_LIMIT), MAX_LIMIT),
    ),
});

/**
 * Zod schema validating `GET /image/:id/transform` query params against image size, crop,
 * rotation, output format, and boolean filter constraints.
 */
export const transformQuerySchema: z.ZodType<TransformImageQueryDto> = z
  .object({
    w: z.unknown().optional(),
    h: z.unknown().optional(),
    crop_w: z.unknown().optional(),
    crop_h: z.unknown().optional(),
    crop_x: z.unknown().optional(),
    crop_y: z.unknown().optional(),
    rotate: z.unknown().optional(),
    format: z.unknown().optional(),
    gray: z.unknown().optional(),
    sepia: z.unknown().optional(),
    remove_bg: z.unknown().optional(),
  })
  .transform((raw, ctx) => {
    const parsedW = parseOptionalIntField(raw.w);
    const parsedH = parseOptionalIntField(raw.h);

    if (
      (parsedW.provided &&
        (!parsedW.valid ||
          parsedW.value! < 1 ||
          parsedW.value! > MAX_IMAGE_DIMENSION)) ||
      (parsedH.provided &&
        (!parsedH.valid ||
          parsedH.value! < 1 ||
          parsedH.value! > MAX_IMAGE_DIMENSION))
    ) {
      addCodedIssue(
        ctx,
        "INVALID_DIMENSIONS",
        `Width and height must be integers between 1 and ${MAX_IMAGE_DIMENSION}`,
      );
      return z.NEVER;
    }

    const hasCropParams =
      raw.crop_w !== undefined ||
      raw.crop_h !== undefined ||
      raw.crop_x !== undefined ||
      raw.crop_y !== undefined;

    let cropW: number | undefined;
    let cropH: number | undefined;
    let cropX: number | undefined;
    let cropY: number | undefined;

    if (hasCropParams) {
      if (raw.crop_w === undefined || raw.crop_h === undefined) {
        addCodedIssue(
          ctx,
          "INVALID_CROP_DIMENSIONS",
          "Both crop_w and crop_h are required when cropping",
        );
        return z.NEVER;
      }

      const cw = parseOptionalIntField(raw.crop_w);
      const ch = parseOptionalIntField(raw.crop_h);
      const cx =
        raw.crop_x !== undefined
          ? parseOptionalIntField(raw.crop_x)
          : { provided: true, value: 0, valid: true };
      const cy =
        raw.crop_y !== undefined
          ? parseOptionalIntField(raw.crop_y)
          : { provided: true, value: 0, valid: true };

      if (
        !cw.valid ||
        !ch.valid ||
        !cx.valid ||
        !cy.valid ||
        cw.value! <= 0 ||
        ch.value! <= 0 ||
        cx.value! < 0 ||
        cy.value! < 0
      ) {
        addCodedIssue(
          ctx,
          "INVALID_CROP_DIMENSIONS",
          "Crop dimensions must be positive integers with non-negative x/y offsets",
        );
        return z.NEVER;
      }

      cropW = cw.value;
      cropH = ch.value;
      cropX = cx.value;
      cropY = cy.value;
    }

    let parsedRotate: number | undefined;
    if (raw.rotate !== undefined) {
      const numericRotate =
        typeof raw.rotate === "string" && raw.rotate.trim() === ""
          ? NaN
          : Number(raw.rotate);
      if (!Number.isFinite(numericRotate)) {
        addCodedIssue(
          ctx,
          "INVALID_ROTATE",
          "Rotation angle must be a valid number",
        );
        return z.NEVER;
      }
      parsedRotate = numericRotate;
    }

    let parsedFormat: TransformImageQueryDto["format"];
    if (raw.format !== undefined) {
      const normalized = String(raw.format).toLowerCase();
      if (
        !ALLOWED_OUTPUT_FORMATS.includes(
          normalized as (typeof ALLOWED_OUTPUT_FORMATS)[number],
        )
      ) {
        addCodedIssue(
          ctx,
          "INVALID_FORMAT",
          "Format must be one of: jpeg, jpg, png, webp",
        );
        return z.NEVER;
      }
      parsedFormat = normalized as TransformImageQueryDto["format"];
    }

    return {
      w: parsedW.provided ? parsedW.value : undefined,
      h: parsedH.provided ? parsedH.value : undefined,
      crop_w: cropW,
      crop_h: cropH,
      crop_x: cropX,
      crop_y: cropY,
      rotate: parsedRotate,
      format: parsedFormat,
      gray: raw.gray === "true" || raw.gray === true,
      sepia: raw.sepia === "true" || raw.sepia === true,
      remove_bg: raw.remove_bg === "true" || raw.remove_bg === true,
    };
  });


const ALLOWED_UPLOAD_MIME_TYPES = [
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
  "image/gif",
] as const;
const MAX_UPLOAD_SIZE_BYTES = 15 * 1024 * 1024;
const IMAGE_KEY_REGEX = /^(image|quarantine)\/[a-f0-9]{64}$/;

/**
 * Zod schema validating `POST /image/upload-url` requests.
 */
export const presignedUploadSchema: z.ZodType<PresignedUploadRequestDto> = z.object({
  contentType: z
    .string({ error: "contentType is required" })
    .trim()
    .toLowerCase()
    .refine(
      (val): val is AllowedUploadMimeType =>
        (ALLOWED_UPLOAD_MIME_TYPES as readonly string[]).includes(val),
      { message: "Invalid file type. Only JPEG, PNG, WEBP, and GIF images are allowed." },
    ),
  sizeBytes: z
    .number({ error: "sizeBytes must be a number" })
    .int("sizeBytes must be an integer")
    .min(1, "File cannot be empty")
    .max(MAX_UPLOAD_SIZE_BYTES, "File size cannot exceed 15 MB"),
});

/**
 * Zod schema validating `POST /image/confirm-upload` requests.
 */
export const confirmUploadSchema: z.ZodType<ConfirmUploadRequestDto> = z.object({
  imageKey: z
    .string({ error: "imageKey is required" })
    .trim()
    .regex(IMAGE_KEY_REGEX, "Invalid imageKey format"),
});
