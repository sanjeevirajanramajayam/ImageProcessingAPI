/**
 * Validated pagination parameters for `GET /image/get-user-images`.
 */
export interface PaginationQueryDto {
  page: number;
  limit: number;
}

/**
 * Validated route parameter for `/image/:id` endpoints.
 */
export interface ImageIdParamDto {
  id: number;
}

/**
 * Validated query parameters for `GET /image/:id/transform`.
 */
export interface TransformImageQueryDto {
  w?: number;
  h?: number;
  crop_w?: number;
  crop_h?: number;
  crop_x?: number;
  crop_y?: number;
  rotate?: number;
  format?: "jpeg" | "jpg" | "png" | "webp";
  gray?: boolean;
  sepia?: boolean;
  remove_bg?: boolean;
}

export interface ImageEntityShape {
  id: number;
  image_id: string;
  user_id: number;
}

export interface UploadedImageDto {
  id: number;
  image_id: string;
  user_id: number;
}

export interface UploadImagesResponseDto {
  uploadedFiles: UploadedImageDto[];
  message: string;
}

export interface ImageWithUrlDto extends UploadedImageDto {
  url: string;
}

export interface PaginationMetaDto {
  page: number;
  limit: number;
  totalImages: number;
  totalPages: number;
  hasNextPage: boolean;
  hasPreviousPage: boolean;
}

export interface PaginatedImagesResponseDto {
  userImages: ImageWithUrlDto[];
  pagination: PaginationMetaDto;
}

export interface ImageDetailResponseDto {
  image_id: string;
  url: string;
}

export interface DeleteImageResponseDto {
  message: string;
}

export type AllowedUploadMimeType =
  | "image/jpeg"
  | "image/jpg"
  | "image/png"
  | "image/webp"
  | "image/gif";

/**
 * Request DTO for `POST /image/upload-url`.
 */
export interface PresignedUploadRequestDto {
  contentType: AllowedUploadMimeType;
  sizeBytes: number;
}

/**
 * Response DTO returned by `POST /image/upload-url`.
 */
export interface PresignedUploadResponseDto {
  uploadUrl: string;
  imageKey: string;
  expiresIn: number;
}

/**
 * Request DTO for `POST /image/confirm-upload`.
 */
export interface ConfirmUploadRequestDto {
  imageKey: string;
}

/**
 * Maps a persisted image record to `UploadedImageDto`.
 */
export function toUploadedImageDto(image: ImageEntityShape): UploadedImageDto {
  return {
    id: image.id,
    image_id: image.image_id,
    user_id: image.user_id,
  };
}

/**
 * Maps an image record and its signed URL to `ImageWithUrlDto`.
 */
export function toImageWithUrlDto(image: ImageEntityShape, url: string): ImageWithUrlDto {
  return {
    ...toUploadedImageDto(image),
    url,
  };
}

/**
 * Maps an image gallery page and counts to `PaginatedImagesResponseDto`.
 */
export function toPaginatedImagesResponseDto(
  userImages: ImageWithUrlDto[],
  page: number,
  limit: number,
  totalImages: number,
): PaginatedImagesResponseDto {
  return {
    userImages,
    pagination: {
      page,
      limit,
      totalImages,
      totalPages: Math.max(1, Math.ceil(totalImages / limit)),
      hasNextPage: page * limit < totalImages,
      hasPreviousPage: page > 1,
    },
  };
}

/**
 * Maps a single-image lookup and pre-signed URL to `ImageDetailResponseDto`.
 */
export function toImageDetailResponseDto(
  image: Pick<ImageEntityShape, "image_id">,
  url: string,
): ImageDetailResponseDto {
  return {
    image_id: image.image_id,
    url,
  };
}
