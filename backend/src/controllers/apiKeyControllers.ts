import crypto from "node:crypto";
import { Request, Response } from "express";
import { prisma } from "../lib/prisma";
import { redisClient } from "../config/redisClient";
import { sendError, logError } from "../utils/errorHandler";
import { encryptSecret } from "../utils/secretCrypto";

export const listApiKeys = async (req: Request, res: Response) => {
  try {
    const keys = await prisma.apiClient.findMany({
      where: { userId: req.user!.id },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        name: true,
        apiKey: true,
        createdAt: true,
      },
    });
    return res.status(200).json({ apiKeys: keys });
  } catch (err) {
    logError("List API keys", err);
    return sendError(res, 500, "API_KEYS_FETCH_FAILED", "Failed to list API keys");
  }
};

export const createApiKey = async (req: Request, res: Response) => {
  try {
    const rawName = typeof req.body?.name === "string" ? req.body.name.trim() : "";
    const name = rawName ? rawName.slice(0, 64) : "Default Key";
    const apiKey = `cli_${crypto.randomBytes(12).toString("hex")}`;
    const signingSecret = `sec_${crypto.randomBytes(32).toString("hex")}`;

    const created = await prisma.apiClient.create({
      data: {
        name,
        apiKey,
        signingSecret: encryptSecret(signingSecret),
        userId: req.user!.id,
      },
    });

    return res.status(201).json({
      id: created.id,
      name: created.name,
      apiKey: created.apiKey,
      signingSecret,
      createdAt: created.createdAt,
    });
  } catch (err) {
    logError("Create API key", err);
    return sendError(res, 500, "API_KEY_CREATE_FAILED", "Failed to create API key");
  }
};

export const revokeApiKey = async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return sendError(res, 400, "INVALID_API_KEY_ID", "Invalid API key ID");
    }

    const existing = await prisma.apiClient.findFirst({
      where: { id, userId: req.user!.id },
    });
    if (!existing) {
      return sendError(res, 404, "API_KEY_NOT_FOUND", "API key not found");
    }

    await prisma.apiClient.delete({ where: { id } });
    await redisClient.del(`apiKeyMeta:${existing.apiKey}`);

    return res.status(200).json({ message: "API key revoked" });
  } catch (err) {
    logError("Revoke API key", err);
    return sendError(res, 500, "API_KEY_REVOKE_FAILED", "Failed to revoke API key");
  }
};
