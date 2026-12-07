import { redisClient } from "./config/redisClient";
import { initMinioBucketWithRetry } from "./config/s3Client";
import { prisma } from "./lib/prisma";
import { logError } from "./utils/errorHandler";
import app from "./app";

const PORT = parseInt(process.env.PORT || "4000", 10);
const SHUTDOWN_TIMEOUT_MS = 10_000;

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

let isShuttingDown = false;

async function gracefulShutdown(signal: string, exitCode = 0) {
  // [WHY]: Container orchestrators send SIGTERM on stop/deploy. Exiting immediately aborts
  //        in-flight uploads/transforms and leaks open MariaDB and Redis connections.
  // [HOW]: Stop accepting new connections via server.close(), drain Prisma and Redis cleanly,
  //        and arm an unref'd timeout fallback so hung sockets cannot stall shutdown forever.
  // [INVARIANTS/WHEN]: Guarded by `isShuttingDown` so repeated signals execute cleanup at most once.
  if (isShuttingDown) {
    return;
  }
  isShuttingDown = true;
  console.log(`Received ${signal}. Starting graceful shutdown...`);

  const forceExitTimer = setTimeout(() => {
    console.error(`Graceful shutdown timed out after ${SHUTDOWN_TIMEOUT_MS}ms; forcing exit.`);
    server.closeAllConnections?.();
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS);
  forceExitTimer.unref();

  try {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => {
        if (err) return reject(err);
        resolve();
      });
    });

    await Promise.allSettled([
      prisma.$disconnect(),
      redisClient.isOpen ? redisClient.close() : Promise.resolve(),
    ]);

    clearTimeout(forceExitTimer);
    console.log("Graceful shutdown complete.");
    process.exit(exitCode);
  } catch (err) {
    logError("Graceful shutdown", err);
    clearTimeout(forceExitTimer);
    process.exit(1);
  }
}

process.on("SIGTERM", () => {
  void gracefulShutdown("SIGTERM", 0);
});

process.on("SIGINT", () => {
  void gracefulShutdown("SIGINT", 0);
});

process.on("unhandledRejection", (reason) => {
  logError("Unhandled rejection", reason);
  void gracefulShutdown("unhandledRejection", 1);
});

process.on("uncaughtException", (err) => {
  logError("Uncaught exception", err);
  void gracefulShutdown("uncaughtException", 1);
});
