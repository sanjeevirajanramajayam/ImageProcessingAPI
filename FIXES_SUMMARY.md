# Summary of All 12 Security & System Design Fixes

This document records all 12 fixes implemented across the backend, frontend, S3 lifecycle, and Docker Compose, along with how each was solved.

---

## 1. Logical & Security Fixes

### 1. `api_key` Ownership Check (`verifyTransformSignatureMiddleware`)
- **Problem**: `verifyTransformSignatureMiddleware` verified that `api_key` existed and `sig` was valid, but did not check whether that `api_key`'s owner owned the requested `imageId`.
- **Fix**: `resolveApiKeyMeta` in `backend/src/middleware/verifyTransformSignature.ts` caches `{ signingSecret, userId }` under `apiKeyMeta:<apiKey>` in Redis (`EX: 900`), and the middleware queries `prisma.images.findFirst({ where: { id: imageId, user_id: meta.userId } })`—returning `403 FORBIDDEN_IMAGE_ACCESS` if the key owner does not own the image.

### 2. Authenticated `GET /image/jobs/:jobId`
- **Problem**: Anyone with a `jobId` could poll `/image/jobs/:jobId` without logging in.
- **Fix**: Added `verifyJWT` to `GET /image/jobs/:jobId` in `backend/src/routes/fileRoutes.ts`, stored `userId` in `TransformJobData`, verified `job.data.userId === req.user!.id` in `getTransformJobStatus` (`403 FORBIDDEN_JOB_ACCESS`), and updated `frontend/src/pages/TransformImage.jsx` to poll with `axiosPrivate.get(job.statusUrl)`.

### 3. Encrypt `ApiClient.signingSecret` at Rest (AES-256-GCM)
- **Problem**: `ApiClient.signingSecret` was stored as plaintext in MySQL.
- **Fix**: Added `backend/src/utils/secretCrypto.ts` (`encryptSecret` / `decryptSecret` using `aes-256-gcm` with `API_KEY_ENCRYPTION_KEY` or SHA-256 of `JWT_REFRESH_TOKEN`). `createApiKey` encrypts before saving to MySQL, and `resolveApiKeyMeta` decrypts on read.

### 4. Multi-Device Refresh Tokens + Access JWT Blocklist on Logout
- **Problem**: `User.refreshToken` held a single token (logging in on a second device logged out the first), and `/logout` left 15-minute access JWTs valid until expiry.
- **Fix**: Added `RefreshSession` (`tokenHash @unique`, `userId`, `expiresAt`) in `backend/prisma/schema.prisma` so multiple devices stay logged in independently. On `GET /logout`, `loginControllers.ts` deletes that device's `RefreshSession` and stores `revokedJwt:<sha256(accessToken)>` in Redis (`EX: 900`), which `verifyJWT.ts` rejects with `403`.

### 5. Rate Limiting on Auth, API Keys & Upload-URL Endpoints
- **Problem**: `transformLimiter` skipped non-`/transform` routes, leaving `/login`, `/register`, `/api-keys`, and `/image/upload-url` unthrottled.
- **Fix**: Added `authLimiter` (`20` req / `15m`) on `/register` & `/login` (`userRoutes.ts`) and `apiActionLimiter` (`60` req / `15m`) on `/api-keys` (`apiKeyRoutes.ts`) & `/image/upload-url` (`fileRoutes.ts`).

### 6. Quarantine Prefix for Direct Uploads + 24h S3 Lifecycle Rule
- **Problem**: Abandoned direct `PUT` uploads sat in `image/` untracked in MySQL.
- **Fix**: `POST /image/upload-url` now issues pre-signed URLs under `quarantine/<64-hex>`. `POST /image/confirm-upload` validates magic bytes via Sharp, promotes valid files to `image/<64-hex>` (`CopyObjectCommand` + `DeleteObjectCommand`), and saves `image/<64-hex>` in MySQL. Added a **1-day** S3 Lifecycle Rule (`expire-quarantine-after-1-day`) on `quarantine/` alongside the 90-day `image/` rule.

---

## 2. System Design Fixes

### 7. CloudFront + OAC Support (`CLOUDFRONT_URL`)
- **Problem**: Returning `302` to rotating 1-hour S3 pre-signed URLs prevented CDN/browser caching.
- **Fix**: Added `CLOUDFRONT_URL` support in `transformImage` (`fileControllers.ts`) and `worker.ts`, plus `CacheControl: "public, max-age=31536000, immutable"` on S3 writes. When `CLOUDFRONT_URL` is set, transforms redirect (`302`) to `${CLOUDFRONT_URL}/${cacheKey}`.

### 8. Separate Queue Redis (`QUEUE_REDIS_URL` with `noeviction`)
- **Problem**: BullMQ shared the cache Redis, risking job eviction if `allkeys-lru` is enabled.
- **Fix**: Updated `transformQueue.ts` and `worker.ts` to read `QUEUE_REDIS_URL || REDIS_URL`, and added a dedicated `redis-queue` service (`--maxmemory-policy noeviction`) in `docker-compose.yaml`.

### 9. Persistent Python `remove_bg_worker.py` Pool
- **Problem**: `utils.ts` spawned `scripts/remove_bg.py` per request, reloading the ONNX model each time.
- **Fix**: Added `PersistentRembgWorker` in `backend/src/utils/utils.ts` to keep `scripts/remove_bg_worker.py` alive over `stdin`/`stdout` JSON lines, keeping the ONNX model warm in RAM.

### 10. End-to-End Streaming S3 Upload (`@aws-sdk/lib-storage`)
- **Problem**: `response.Body.pipe(transformStream).toBuffer()` still buffered the compressed output in Node RAM before `PutObjectCommand`.
- **Fix**: Added `@aws-sdk/lib-storage` to `backend/package.json` and piped `response.Body.pipe(transformStream)` directly into `new Upload({ client: s3, params: ... }).done()`.

### 11. Docker Compose `worker` Service & `prisma migrate deploy`
- **Problem**: `docker-compose.yaml` lacked a `worker` container and used `prisma db push` in `migrate`.
- **Fix**: Added the `worker` service (`npm run worker`) and updated `migrate` to run `npx prisma migrate deploy || npx prisma db push`.

### 12. Documentation (`FIXES_SUMMARY.md`)
- **Fix**: Created this `FIXES_SUMMARY.md` file at the repository root summarizing every fix and how it works.
