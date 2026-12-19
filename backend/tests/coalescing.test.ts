import { describe, expect, it, vi, beforeEach } from "vitest";
import { coalesceTransform, runWithRedisLock } from "../src/controllers/fileControllers";
import { redisClient } from "../src/config/redisClient";

vi.mock("../src/config/redisClient", () => ({
  redisClient: {
    get: vi.fn(),
    set: vi.fn(),
    eval: vi.fn(),
    del: vi.fn(),
    incr: vi.fn(),
    scanIterator: vi.fn(),
  },
}));

vi.mock("../src/config/s3Client", () => ({
  default: { send: vi.fn() },
  publicS3: { send: vi.fn() },
  ensureBucketExists: vi.fn(),
}));

describe("coalesceTransform (single-flight cache stampede protection)", () => {
  it("runs computeUrl once for concurrent callers sharing the same cacheKey", async () => {
    let calls = 0;
    const key = `image/abc/cache/same-${Date.now()}`;

    const computeUrl = async () => {
      calls += 1;
      await new Promise((resolve) => setTimeout(resolve, 25));
      return "https://example.com/signed-url";
    };

    const results = await Promise.all(
      Array.from({ length: 20 }, () => coalesceTransform(key, computeUrl)),
    );

    expect(calls).toBe(1);
    expect(results).toHaveLength(20);
    expect(new Set(results)).toEqual(new Set(["https://example.com/signed-url"]));
  });

  it("cleans up in-flight entry after failure so subsequent requests can retry", async () => {
    const key = `image/abc/cache/fail-${Date.now()}`;
    let attempt = 0;

    await expect(
      coalesceTransform(key, async () => {
        attempt += 1;
        throw new Error("transient S3 error");
      }),
    ).rejects.toThrow("transient S3 error");

    const retryResult = await coalesceTransform(key, async () => {
      attempt += 1;
      return "https://example.com/recovered";
    });

    expect(attempt).toBe(2);
    expect(retryResult).toBe("https://example.com/recovered");
  });
});

describe("runWithRedisLock (distributed stampede protection)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("acquires NX EX lock, computes once, and releases lock via Lua eval", async () => {
    vi.mocked(redisClient.set).mockResolvedValue("OK");
    vi.mocked(redisClient.get).mockResolvedValue(null);
    vi.mocked(redisClient.eval).mockResolvedValue(1);

    const compute = vi.fn().mockResolvedValue("https://example.com/winner");
    const result = await runWithRedisLock("image/1/cache/abc", compute);

    expect(result).toBe("https://example.com/winner");
    expect(compute).toHaveBeenCalledTimes(1);
    expect(redisClient.set).toHaveBeenCalledWith(
      "lock:image/1/cache/abc",
      expect.any(String),
      { NX: true, EX: 15 },
    );
    expect(redisClient.eval).toHaveBeenCalledTimes(1);
  });

  it("waits and reads from Redis when another server holds the lock", async () => {
    vi.mocked(redisClient.set).mockResolvedValue(null);
    vi.mocked(redisClient.get)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce("https://example.com/from-winner");

    const compute = vi.fn();
    const result = await runWithRedisLock("image/1/cache/xyz", compute, {
      pollBaseMs: 5,
      maxWaitMs: 500,
    });

    expect(result).toBe("https://example.com/from-winner");
    expect(compute).not.toHaveBeenCalled();
    expect(redisClient.eval).not.toHaveBeenCalled();
  });
});
