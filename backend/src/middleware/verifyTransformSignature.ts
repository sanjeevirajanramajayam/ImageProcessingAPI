import { NextFunction, Request, Response } from "express";
import { prisma } from "../lib/prisma";
import { redisClient } from "../config/redisClient";
import { sendError } from "../utils/errorHandler";
import { verifyTransformSignature } from "../utils/transformSigning";
import { decryptSecret } from "../utils/secretCrypto";

interface ApiKeyMeta {
  signingSecret: string;
  userId: number;
}

async function resolveApiKeyMeta(apiKey: string): Promise<ApiKeyMeta | null> {
  const cacheKey = `apiKeyMeta:${apiKey}`;
  const cached = await redisClient.get(cacheKey);
  if (cached) {
    return JSON.parse(cached) as ApiKeyMeta;
  }

  const client = await prisma.apiClient.findUnique({
    where: { apiKey },
    select: { signingSecret: true, userId: true },
  });
  if (!client) {
    return null;
  }

  const meta: ApiKeyMeta = {
    signingSecret: decryptSecret(client.signingSecret),
    userId: client.userId,
  };
  await redisClient.set(cacheKey, JSON.stringify(meta), { EX: 900 });
  return meta;
}

/**
 * Verifies HMAC-SHA256 `?exp=...&sig=...` on `GET /image/:id/transform`:
 * - If `api_key` is present, resolves that client's per-app `signingSecret` (Redis -> MySQL)
 *   and verifies that the key's owner actually owns `imageId`.
 * - Otherwise, falls back to `TRANSFORM_SIGNING_SECRET` when configured.
 */
export async function verifyTransformSignatureMiddleware(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  const imageId = Number(req.params.id);
  if (!Number.isInteger(imageId) || imageId <= 0) {
    return sendError(res, 400, "INVALID_IMAGE_ID", "Invalid imageId");
  }

  const apiKey = typeof req.query.api_key === "string" ? req.query.api_key.trim() : "";
  let secret: string | undefined;

  if (apiKey) {
    const meta = await resolveApiKeyMeta(apiKey);
    if (!meta) {
      return sendError(res, 403, "INVALID_API_KEY", "Unknown or revoked API key");
    }
    const owned = await prisma.images.findFirst({
      where: { id: imageId, user_id: meta.userId },
      select: { id: true },
    });
    if (!owned) {
      return sendError(res, 403, "FORBIDDEN_IMAGE_ACCESS", "API key does not own this image");
    }
    secret = meta.signingSecret;
  } else {
    secret = process.env.TRANSFORM_SIGNING_SECRET;
  }

  if (!secret) {
    return next();
  }

  const query: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(req.query)) {
    if (typeof v === "string") {
      query[k] = v;
    }
  }

  const check = verifyTransformSignature(imageId, query, secret);
  if (!check.valid) {
    return sendError(
      res,
      403,
      "INVALID_TRANSFORM_SIGNATURE",
      check.reason || "Invalid transform signature",
    );
  }

  return next();
}
