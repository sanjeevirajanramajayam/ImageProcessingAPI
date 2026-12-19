import express from "express";
import verifyJWT from "../middleware/verifyJWT";
import { apiActionLimiter } from "../middleware/rateLimiter";
import {
  createApiKey,
  listApiKeys,
  revokeApiKey,
} from "../controllers/apiKeyControllers";

const router = express.Router();

router.get("/", verifyJWT, listApiKeys);
router.post("/", verifyJWT, apiActionLimiter, createApiKey);
router.delete("/:id", verifyJWT, apiActionLimiter, revokeApiKey);

export default router;
