import express from "express";
import multer from "multer";
import {
  transformImage,
  signTransformUrl,
  getTransformJobStatus,
  uploadFiles,
  requestPresignedUploadUrl,
  confirmDirectUpload,
  viewFile,
  viewFiles,
  deleteImage,
} from "../controllers/fileControllers";
import verifyJWT from "./../middleware/verifyJWT";
import { apiActionLimiter, transformLimiter } from "../middleware/rateLimiter";
import { validateRequest } from "../middleware/validateRequest";
import { verifyTransformSignatureMiddleware } from "../middleware/verifyTransformSignature";
import {
  confirmUploadSchema,
  imageIdParamSchema,
  paginationQuerySchema,
  presignedUploadSchema,
  transformQuerySchema,
} from "../schemas";

const ALLOWED_MIME_TYPES = new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
  "image/gif",
]);

const MAX_FILE_SIZE_BYTES = 15 * 1024 * 1024; // 15 MB per file
const MAX_FILES_PER_REQUEST = 10;

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_FILE_SIZE_BYTES,
    files: MAX_FILES_PER_REQUEST,
  },
  fileFilter: (_req, file, cb) => {
    if (!ALLOWED_MIME_TYPES.has(file.mimetype.toLowerCase())) {
      const err = new Error(
        "Invalid file type. Only JPEG, PNG, WEBP, and GIF images are allowed.",
      ) as Error & { statusCode?: number; code?: string };
      err.statusCode = 400;
      err.code = "INVALID_FILE_TYPE";
      return cb(err);
    }
    cb(null, true);
  },
});

const router = express.Router();

router.post("/upload", verifyJWT, upload.array("file"), uploadFiles);
router.post(
  "/upload-url",
  verifyJWT,
  apiActionLimiter,
  validateRequest({ body: presignedUploadSchema }),
  requestPresignedUploadUrl,
);
router.post(
  "/confirm-upload",
  verifyJWT,
  validateRequest({ body: confirmUploadSchema }),
  confirmDirectUpload,
);
router.get(
  "/get-user-images",
  verifyJWT,
  validateRequest({ query: paginationQuerySchema }),
  viewFiles,
);
router.get("/jobs/:jobId", verifyJWT, getTransformJobStatus);
router.get(
  "/:id/sign-url",
  verifyJWT,
  validateRequest({ params: imageIdParamSchema, query: transformQuerySchema }),
  signTransformUrl,
);
router.get(
  "/:id/transform",
  transformLimiter,
  verifyTransformSignatureMiddleware,
  validateRequest({ params: imageIdParamSchema, query: transformQuerySchema }),
  transformImage,
);
router.get(
  "/:id",
  verifyJWT,
  validateRequest({ params: imageIdParamSchema }),
  viewFile,
);
router.delete(
  "/:id",
  verifyJWT,
  validateRequest({ params: imageIdParamSchema }),
  deleteImage,
);

export default router;
