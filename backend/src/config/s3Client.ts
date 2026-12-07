import dotenv from "dotenv";
import {
  S3Client,
  HeadBucketCommand,
  CreateBucketCommand,
} from "@aws-sdk/client-s3";
import { logError } from "../utils/errorHandler";

dotenv.config();

const s3Endpoint = process.env.S3_ENDPOINT;
const publicS3Endpoint = process.env.PUBLIC_S3_ENDPOINT || s3Endpoint;

let s3: S3Client;
let publicS3: S3Client;

if (s3Endpoint) {
  const minioRegion = process.env.MINIO_REGION || "us-east-1";
  const minioAccessKey = process.env.MINIO_ACCESS_KEY || "admin";
  const minioSecretKey = process.env.MINIO_SECRET_KEY || "password";

  s3 = new S3Client({
    endpoint: s3Endpoint,
    credentials: {
      accessKeyId: minioAccessKey,
      secretAccessKey: minioSecretKey,
    },
    region: minioRegion,
    forcePathStyle: true,
  });

  publicS3 = new S3Client({
    endpoint: publicS3Endpoint,
    credentials: {
      accessKeyId: minioAccessKey,
      secretAccessKey: minioSecretKey,
    },
    region: minioRegion,
    forcePathStyle: true,
  });
} else {
  const bucketRegion = process.env.BUCKET_REGION!;
  const bucketAccessKey = process.env.ACCESS_KEY!;
  const bucketSecretAccess = process.env.SECRET_ACCESS_KEY!;

  s3 = new S3Client({
    credentials: {
      accessKeyId: bucketAccessKey,
      secretAccessKey: bucketSecretAccess,
    },
    region: bucketRegion,
  });

  publicS3 = new S3Client({
    credentials: {
      accessKeyId: bucketAccessKey,
      secretAccessKey: bucketSecretAccess,
    },
    region: bucketRegion,
  });
}

let bucketVerified = false;
let bucketCheckPromise: Promise<void> | null = null;

function isBucketMissingError(err: any): boolean {
  const statusCode = err?.$metadata?.httpStatusCode;
  const name = err?.name || err?.Code;
  return statusCode === 404 || name === "NotFound" || name === "NoSuchBucket";
}

function isBucketAlreadyExistsError(err: any): boolean {
  const name = err?.name || err?.Code;
  return name === "BucketAlreadyOwnedByYou" || name === "BucketAlreadyExists";
}

/**
 * Ensures the configured bucket exists when using a custom S3 endpoint (e.g. MinIO).
 */
export async function ensureBucketExists(): Promise<void> {
  // [WHY]: First-time MinIO volumes start empty with no buckets, causing PutObjectCommand uploads
  //        to fail with NoSuchBucket. AWS S3 buckets are pre-provisioned externally and globally
  //        namespaced, so auto-creation is scoped strictly to custom S3_ENDPOINT setups (MinIO).
  // [HOW]: Fast-return once `bucketVerified` is true, deduplicate concurrent checks via
  //        `bucketCheckPromise`, probe with HeadBucketCommand, and issue CreateBucketCommand
  //        if a 404/NoSuchBucket is returned (ignoring already-owned race errors).
  // [INVARIANTS/WHEN]: No-op when `S3_ENDPOINT` or `BUCKET_NAME` is unset. `bucketVerified`
  //                    only flips true after HeadBucket or CreateBucket succeeds, so transient
  //                    network failures remain retryable on subsequent calls.
  const bucketName = process.env.BUCKET_NAME;
  if (!process.env.S3_ENDPOINT || !bucketName || bucketVerified) {
    return;
  }

  if (bucketCheckPromise) {
    return bucketCheckPromise;
  }

  bucketCheckPromise = (async () => {
    try {
      await s3.send(new HeadBucketCommand({ Bucket: bucketName }));
      bucketVerified = true;
    } catch (err: any) {
      if (!isBucketMissingError(err)) {
        throw err;
      }

      try {
        await s3.send(new CreateBucketCommand({ Bucket: bucketName }));
        console.log(`Created MinIO bucket: ${bucketName}`);
      } catch (createErr: any) {
        if (!isBucketAlreadyExistsError(createErr)) {
          throw createErr;
        }
      }
      bucketVerified = true;
    } finally {
      bucketCheckPromise = null;
    }
  })();

  return bucketCheckPromise;
}

/**
 * Retries MinIO bucket initialization on server boot while the MinIO container may still be starting.
 */
export async function initMinioBucketWithRetry(
  maxAttempts = 5,
  delayMs = 2000,
): Promise<void> {
  // [WHY]: In docker-compose.yaml, `backend` does not wait for `minio` health, so MinIO may still
  //        be binding port 9000 when Node starts. A single boot check would fail on cold start.
  // [HOW]: Attempt `ensureBucketExists` up to `maxAttempts` times with `delayMs` backoff.
  // [INVARIANTS/WHEN]: Never crashes server boot; if MinIO is still unreachable after retries,
  //                    logs the error and `uploadFiles` retries `ensureBucketExists` on demand.
  if (!process.env.S3_ENDPOINT) {
    return;
  }

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      await ensureBucketExists();
      return;
    } catch (err) {
      if (attempt === maxAttempts) {
        logError("MinIO bucket initialization", err);
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}

export { publicS3 };
export default s3;

