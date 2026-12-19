import { ImageProcessingClientConfig, OutputImageFormat, TransformOptions } from "./types.js";

export const MAX_IMAGE_DIMENSION = 4096;
const ALLOWED_FORMATS = new Set<OutputImageFormat>(["jpeg", "jpg", "png", "webp"]);

export function validateClientConfig(config: ImageProcessingClientConfig): string {
  if (!config || typeof config !== "object") {
    throw new TypeError("Client config must be an object");
  }
  if (!config.baseUrl || typeof config.baseUrl !== "string") {
    throw new TypeError("baseUrl is required");
  }
  let parsed: URL;
  try {
    parsed = new URL(config.baseUrl);
  } catch {
    throw new TypeError("baseUrl must be a valid URL");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new TypeError("baseUrl must use http or https");
  }
  if (!config.signingSecret || typeof config.signingSecret !== "string" || config.signingSecret.trim() === "") {
    throw new TypeError("signingSecret must be a non-empty string");
  }
  if (config.defaultExpiresInSeconds !== undefined) {
    if (!Number.isInteger(config.defaultExpiresInSeconds) || config.defaultExpiresInSeconds <= 0) {
      throw new RangeError("defaultExpiresInSeconds must be a positive integer");
    }
  }
  return config.baseUrl.replace(/\/+$/, "");
}

export function validateImageId(imageId: number): void {
  if (!Number.isInteger(imageId) || imageId <= 0) {
    throw new RangeError("imageId must be a positive integer");
  }
}

export function validateTransformOptions(options: TransformOptions = {}): void {
  if (options.width !== undefined && (!Number.isInteger(options.width) || options.width < 1 || options.width > MAX_IMAGE_DIMENSION)) {
    throw new RangeError(`width must be an integer between 1 and ${MAX_IMAGE_DIMENSION}`);
  }
  if (options.height !== undefined && (!Number.isInteger(options.height) || options.height < 1 || options.height > MAX_IMAGE_DIMENSION)) {
    throw new RangeError(`height must be an integer between 1 and ${MAX_IMAGE_DIMENSION}`);
  }
  if (options.crop) {
    const { width, height, x = 0, y = 0 } = options.crop;
    if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
      throw new RangeError("crop.width and crop.height must be positive integers");
    }
    if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0) {
      throw new RangeError("crop.x and crop.y must be non-negative integers");
    }
  }
  if (options.rotate !== undefined && !Number.isFinite(options.rotate)) {
    throw new RangeError("rotate must be a finite number");
  }
  if (options.format !== undefined) {
    const normalized = String(options.format).toLowerCase() as OutputImageFormat;
    if (!ALLOWED_FORMATS.has(normalized)) {
      throw new RangeError("format must be one of: jpeg, jpg, png, webp");
    }
  }
}
