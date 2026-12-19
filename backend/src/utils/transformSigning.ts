import crypto from "node:crypto";

export interface SignedTransformParams {
  imageId: number;
  query: Record<string, string | number | boolean | undefined>;
  expiresInSeconds?: number;
  secret: string;
}

/**
 * Builds a canonical payload string (`GET\n/image/<id>/transform\n<sortedQueryWithoutSig>`)
 * so parameter ordering never affects HMAC verification.
 */
export function buildCanonicalTransformPayload(
  imageId: number,
  query: Record<string, string | number | boolean | undefined>,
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

export function signTransformQuery(options: SignedTransformParams): {
  exp: number;
  sig: string;
  queryString: string;
} {
  const ttl = options.expiresInSeconds ?? 3600;
  const exp = Math.floor(Date.now() / 1000) + ttl;
  const queryWithExp: Record<string, string | number | boolean | undefined> = {
    ...options.query,
    exp,
  };
  const payload = buildCanonicalTransformPayload(options.imageId, queryWithExp);
  const sig = crypto
    .createHmac("sha256", options.secret)
    .update(payload)
    .digest("base64url");

  const params = new URLSearchParams();
  for (const key of Object.keys(queryWithExp).sort()) {
    const val = queryWithExp[key];
    if (val !== undefined && val !== "") {
      params.append(key, String(val));
    }
  }
  params.append("sig", sig);

  return { exp, sig, queryString: params.toString() };
}

export function verifyTransformSignature(
  imageId: number,
  query: Record<string, string | number | boolean | undefined>,
  secret: string,
): { valid: boolean; reason?: string } {
  const sig = typeof query.sig === "string" ? query.sig : "";
  const exp = Number(query.exp);

  if (!sig || !Number.isFinite(exp)) {
    return { valid: false, reason: "Missing signature or expiration" };
  }

  const now = Math.floor(Date.now() / 1000);
  if (exp < now) {
    return { valid: false, reason: "Transform URL has expired" };
  }

  const expectedPayload = buildCanonicalTransformPayload(imageId, query);
  const expectedSig = crypto
    .createHmac("sha256", secret)
    .update(expectedPayload)
    .digest("base64url");

  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return { valid: false, reason: "Invalid transform signature" };
  }

  return { valid: true };
}
