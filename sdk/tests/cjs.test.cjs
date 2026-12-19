const test = require("node:test");
const assert = require("node:assert/strict");
const { ImageProcessingClient } = require("../dist/cjs/index.js");

test("CommonJS require() works for ImageProcessingClient", () => {
  const client = new ImageProcessingClient({
    baseUrl: "http://localhost:4000",
    signingSecret: "cjs-secret",
  });

  const url = client.signedTransformUrl(9, { width: 300, format: "png" });
  assert.equal(client.verifyTransformUrl(url).valid, true);
});
