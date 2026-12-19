export type OutputImageFormat = "jpeg" | "jpg" | "png" | "webp";

export interface CropOptions {
  width: number;
  height: number;
  x?: number;
  y?: number;
}

export interface TransformOptions {
  width?: number;
  height?: number;
  crop?: CropOptions;
  rotate?: number;
  format?: OutputImageFormat;
  grayscale?: boolean;
  sepia?: boolean;
  removeBg?: boolean;
}

export interface ImageProcessingClientConfig {
  baseUrl: string;
  signingSecret: string;
  apiKey?: string;
  defaultExpiresInSeconds?: number;
}

export interface VerifyResult {
  valid: boolean;
  reason?: string;
}
