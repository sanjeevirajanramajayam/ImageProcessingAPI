import { ImageProcessingClient } from "./dist/esm/index.js";

const BASE_URL = process.env.API_URL || "http://localhost:4000";

async function main() {
  const email = `sdk-demo-${Date.now()}@example.com`;
  const password = "DemoPassword1!";

  // 1. Register & login a demo user
  await fetch(`${BASE_URL}/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "SDK Demo", email, password }),
  });

  const loginRes = await fetch(`${BASE_URL}/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  const { accessToken } = await loginRes.json();

  // 2. Upload a minimal valid 1x1 PNG
  const tinyPng = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  );
  const form = new FormData();
  form.append("file", new Blob([tinyPng], { type: "image/png" }), "demo.png");

  const uploadRes = await fetch(`${BASE_URL}/image/upload`, {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}` },
    body: form,
  });
  const uploadData = await uploadRes.json();
  const imageId = uploadData.uploadedFiles[0].id;

  // 3. Create a per-client API key
  const keyRes = await fetch(`${BASE_URL}/api-keys`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ name: "Live SDK Demo" }),
  });
  const { apiKey, signingSecret } = await keyRes.json();

  // 4. Use ImageProcessingClient from the SDK to sign a transform URL
  const client = new ImageProcessingClient({
    baseUrl: BASE_URL,
    apiKey,
    signingSecret,
  });

  const signedUrl = client.signedTransformUrl(imageId, {
    width: 200,
    format: "webp",
    grayscale: true,
  });

  console.log("\nGenerated Signed URL:\n", signedUrl);

  // 5. Fetch the signed URL (follows 302 redirect to MinIO/S3)
  const imgRes = await fetch(signedUrl);
  const buf = Buffer.from(await imgRes.arrayBuffer());
  console.log(`\nSigned fetch status: HTTP ${imgRes.status} (${buf.length} bytes, ${imgRes.headers.get("content-type")})`);

  // 6. Tamper test: changing w=200 -> w=201 must fail with 403
  const tamperedUrl = signedUrl.replace("w=200", "w=201");
  const tamperRes = await fetch(tamperedUrl);
  console.log(`Tampered fetch status: HTTP ${tamperRes.status}`, await tamperRes.json());
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
