import "dotenv/config";
import { Worker } from "bullmq";
import { GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import s3, { publicS3 } from "./config/s3Client";
import { redisClient } from "./config/redisClient";
import { applyTransformations } from "./utils/utils";
import {
  TRANSFORM_QUEUE_NAME,
  TransformJobData,
  TransformJobResult,
} from "./queues/transformQueue";

const bucketName = process.env.BUCKET_NAME!;
const redisUrl =
  process.env.QUEUE_REDIS_URL || process.env.REDIS_URL || "redis://localhost:6379";

const worker = new Worker<TransformJobData, TransformJobResult>(
  TRANSFORM_QUEUE_NAME,
  async (job) => {
    const { imageKey, cacheKey, transformations } = job.data;

    const response = await s3.send(
      new GetObjectCommand({ Bucket: bucketName, Key: imageKey }),
    );
    if (!response.Body) {
      throw new Error("Failed to fetch original image from S3");
    }

    const byteArray = await response.Body.transformToByteArray();
    const imageBuffer = Buffer.from(byteArray);

    const { finalBuffer, outputFormat } = await applyTransformations(
      imageBuffer,
      transformations,
    );

    await s3.send(
      new PutObjectCommand({
        Bucket: bucketName,
        Key: cacheKey,
        Body: finalBuffer,
        ContentType: `image/${outputFormat}`,
        CacheControl: "public, max-age=31536000, immutable",
      }),
    );

    const cloudfrontUrl = process.env.CLOUDFRONT_URL?.replace(/\/+$/, "");
    const url = cloudfrontUrl
      ? `${cloudfrontUrl}/${cacheKey}`
      : await getSignedUrl(
          publicS3 as unknown as Parameters<typeof getSignedUrl>[0],
          new GetObjectCommand({
            Bucket: bucketName,
            Key: cacheKey,
            ResponseContentDisposition: "inline",
          }) as unknown as Parameters<typeof getSignedUrl>[1],
          { expiresIn: 3600 },
        );

    await redisClient.set(cacheKey, url, { EX: 3000 });
    return { url };
  },
  {
    connection: { url: redisUrl },
    concurrency: 2,
  },
);

worker.on("ready", () => {
  console.log(`BullMQ transform worker listening on ${TRANSFORM_QUEUE_NAME}`);
});

worker.on("failed", (job, err) => {
  console.error(`Transform job ${job?.id} failed:`, err);
});
