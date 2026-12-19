import { Queue } from "bullmq";

export interface TransformJobData {
  userId: number;
  imageId: number;
  imageKey: string;
  cacheKey: string;
  transformations: Record<string, unknown>;
}

export interface TransformJobResult {
  url: string;
}

const redisUrl =
  process.env.QUEUE_REDIS_URL || process.env.REDIS_URL || "redis://localhost:6379";

export const TRANSFORM_QUEUE_NAME = "image-transforms";

export const transformQueue = new Queue<TransformJobData, TransformJobResult>(
  TRANSFORM_QUEUE_NAME,
  {
    connection: { url: redisUrl },
    defaultJobOptions: {
      attempts: 2,
      backoff: { type: "exponential", delay: 2000 },
      removeOnComplete: { age: 3600, count: 1000 },
      removeOnFail: { age: 3600, count: 500 },
    },
  },
);

/**
 * Enqueues an async transform job deduplicated by `cacheKey` (safe for BullMQ `jobId`).
 */
export async function enqueueTransformJob(data: TransformJobData) {
  const jobId = data.cacheKey.replace(/[^a-zA-Z0-9_-]/g, "_");
  const job = await transformQueue.add("transform", data, { jobId });
  return job;
}
