import test from "node:test";
import assert from "node:assert/strict";
import {
  ImageProcessingClient,
  createSignedTransformUrl,
  verifySignedTransformUrl,
} from "../dist/esm/index.js";

const SECRET = "super-secret-client-key";

test("ImageProcessingClient signs and verifies a transform URL", () => {
  const client = new ImageProcessingClient({
    baseUrl: "http://localhost:4000/",
    signingSecret: SECRET,
    apiKey: "cli_123",
  });

  const url = client.signedTransformUrl(42, {
    width: 800,
    height: 600,
    format: "webp",
    grayscale: true,
    crop: { width: 400, height: 300, x: 10, y: 20 },
  });

  const parsed = new URL(url);
  assert.equal(parsed.pathname, "/image/42/transform");
  assert.equal(parsed.searchParams.get("api_key"), "cli_123");
  assert.equal(parsed.searchParams.get("w"), "800");
  assert.equal(parsed.searchParams.get("format"), "webp");
  assert.equal(parsed.searchParams.get("gray"), "true");
  assert.ok(parsed.searchParams.get("sig"));

  assert.deepEqual(client.verifyTransformUrl(url), { valid: true });
});

test("rejects tampered query parameters or wrong secret", () => {
  const client = new ImageProcessingClient({
    baseUrl: "https://api.example.com",
    signingSecret: SECRET,
  });

  const url = client.signedTransformUrl(7, { width: 400 });
  const tampered = url.replace("w=400", "w=401");

  assert.equal(client.verifyTransformUrl(tampered).valid, false);
  assert.equal(verifySignedTransformUrl(url, "wrong-secret").valid, false);
});

test("rejects expired URLs", () => {
  const url = createSignedTransformUrl({
    baseUrl: "http://localhost:4000",
    imageId: 5,
    signingSecret: SECRET,
    options: { width: 200 },
    expiresInSeconds: 60,
    nowSeconds: 1000,
  });

  assert.deepEqual(verifySignedTransformUrl(url, SECRET, 1030), { valid: true });
  assert.deepEqual(verifySignedTransformUrl(url, SECRET, 1061), {
    valid: false,
    reason: "Transform URL has expired",
  });
});

test("validates imageId and transform bounds upfront", () => {
  const client = new ImageProcessingClient({
    baseUrl: "http://localhost:4000",
    signingSecret: SECRET,
  });

  assert.throws(() => client.signedTransformUrl(0, { width: 100 }), RangeError);
  assert.throws(() => client.signedTransformUrl(1, { width: 5000 }), RangeError);
  assert.throws(() => client.signedTransformUrl(1, { format: "bmp" }), RangeError);
});
