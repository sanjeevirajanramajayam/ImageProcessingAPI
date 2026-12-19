import { createSignedTransformUrl, verifySignedTransformUrl } from "./signing.js";
import { ImageProcessingClientConfig, TransformOptions, VerifyResult } from "./types.js";
import { validateClientConfig, validateImageId, validateTransformOptions } from "./validation.js";

export class ImageProcessingClient {
  private readonly baseUrl: string;
  private readonly signingSecret: string;
  private readonly apiKey?: string;
  private readonly defaultExpiresInSeconds: number;

  constructor(config: ImageProcessingClientConfig) {
    this.baseUrl = validateClientConfig(config);
    this.signingSecret = config.signingSecret;
    this.apiKey = config.apiKey;
    this.defaultExpiresInSeconds = config.defaultExpiresInSeconds ?? 3600;
  }

  signedTransformUrl(
    imageId: number,
    options: TransformOptions = {},
    expiresInSeconds = this.defaultExpiresInSeconds,
  ): string {
    validateImageId(imageId);
    validateTransformOptions(options);

    return createSignedTransformUrl({
      baseUrl: this.baseUrl,
      imageId,
      signingSecret: this.signingSecret,
      options,
      apiKey: this.apiKey,
      expiresInSeconds,
    });
  }

  verifyTransformUrl(url: string, nowSeconds?: number): VerifyResult {
    return verifySignedTransformUrl(url, this.signingSecret, nowSeconds);
  }
}
