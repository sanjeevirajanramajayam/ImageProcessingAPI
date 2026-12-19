import crypto from "node:crypto";
import { TransformOptions, VerifyResult } from "./types.js";

export function toQueryRecord(
  options: TransformOptions = {},
  apiKey?: string,
): Record<string, string | number | undefined> {
  const record: Record<string, string | number | undefined> = {};

  if (apiKey) record.api_key = apiKey;
  if (options.width !== undefined) record.w = options.width;
  if (options.height !== undefined) record.h = options.height;
  if (options.crop) {
    record.crop_w = options.crop.width;
    record.crop_h = options.crop.height;
    record.crop_x = options.crop.x ?? 0;
    record.crop_y = options.crop.y ?? 0;
  }
  if (options.rotate !== undefined && options.rotate !== 0) {
    record.rotate = options.rotate;
  }
  if (options.format !== undefined) {
    record.format = String(options.format).toLowerCase();
  }
  if (options.grayscale) record.gray = "true";
  if (options.sepia) record.sepia = "true";
  if (options.removeBg) record.remove_bg = "true";

  return record;
}

export function buildCanonicalPayload(
  imageId: number,
  query: Record<string, string | number | undefined>,
): string {
  const params = new URLSearchParams();
  const keys = Object.keys(query)
    .filter((k) => k !== "sig" && k !== "t" && query[k] !== undefined && query[k] !== "")
    .sort();

  for (const key of keys) {
    params.append(key, String(query[key]));
  }

  return `GET\n/image/${imageId}/transform\n${params.toString()}`;
}

export function createSignedTransformUrl(params: {
  baseUrl: string;
  imageId: number;
  signingSecret: string;
  options?: TransformOptions;
  apiKey?: string;
  expiresInSeconds?: number;
  nowSeconds?: number;
}): string {
  const ttl = params.expiresInSeconds ?? 3600;
  const now = params.nowSeconds ?? Math.floor(Date.now() / 1000);
  const exp = now + ttl;

  const queryWithExp: Record<string, string | number | undefined> = {
    ...toQueryRecord(params.options, params.apiKey),
    exp,
  };

  const payload = buildCanonicalPayload(params.imageId, queryWithExp);
  const sig = crypto
    .createHmac("sha256", params.signingSecret)
    .update(payload)
    .digest("base64url");

  const urlParams = new URLSearchParams();
  for (const key of Object.keys(queryWithExp).sort()) {
    const val = queryWithExp[key];
    if (val !== undefined && val !== "") {
      urlParams.append(key, String(val));
    }
  }
  urlParams.append("sig", sig);

  const cleanBase = params.baseUrl.replace(/\/+$/, "");
  return `${cleanBase}/image/${params.imageId}/transform?${urlParams.toString()}`;
}

export function verifySignedTransformUrl(
  fullUrl: string,
  signingSecret: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): VerifyResult {
  let parsed: URL;
  try {
    parsed = new URL(fullUrl);
  } catch {
    return { valid: false, reason: "Invalid URL" };
  }

  const match = parsed.pathname.match(/\/image\/(\d+)\/transform$/);
  if (!match) {
    return { valid: false, reason: "URL path is not a transform endpoint" };
  }

  const imageId = Number(match[1]);
  const sig = parsed.searchParams.get("sig") || "";
  const exp = Number(parsed.searchParams.get("exp"));

  if (!sig || !Number.isFinite(exp)) {
    return { valid: false, reason: "Missing signature or expiration" };
  }
  if (exp < nowSeconds) {
    return { valid: false, reason: "Transform URL has expired" };
  }

  const query: Record<string, string | undefined> = {};
  parsed.searchParams.forEach((value, key) => {
    query[key] = value;
  });

  const expectedPayload = buildCanonicalPayload(imageId, query);
  const expectedSig = crypto
    .createHmac("sha256", signingSecret)
    .update(expectedPayload)
    .digest("base64url");

  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return { valid: false, reason: "Invalid transform signature" };
  }

  return { valid: true };
}
