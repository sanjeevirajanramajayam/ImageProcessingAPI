import { redisClient } from "./config/redisClient";
import { initMinioBucketWithRetry } from "./config/s3Client";
import { logError } from "./utils/errorHandler";
import app from "./app";

const PORT = parseInt(process.env.PORT || "4000", 10);

const server = app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
  // [WHY]: Ensure the local MinIO bucket exists as soon as the server boots without blocking listen().
  // [HOW]: Fire-and-forget retry loop that creates BUCKET_NAME if S3_ENDPOINT is configured.
  // [INVARIANTS/WHEN]: Only runs when S3_ENDPOINT is set; failures are logged, not fatal.
  void initMinioBucketWithRetry();
});

server.on("error", (err) => {
  logError("Server startup", err);
  process.exit(1);
});
