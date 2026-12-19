# image-processing-api-sdk

Zero-dependency Node.js SDK (`>=18`) for generating and verifying HMAC-SHA256 signed transform URLs for **ImageProcessingAPI**.

## Install

```bash
npm install ../sdk
```

## Usage (ESM)

```js
import { ImageProcessingClient } from "image-processing-api-sdk";

const images = new ImageProcessingClient({
  baseUrl: "http://localhost:4000",
  signingSecret: process.env.TRANSFORM_SIGNING_SECRET,
  apiKey: "cli_123", // optional per-client identifier
  defaultExpiresInSeconds: 3600,
});

const url = images.signedTransformUrl(42, {
  width: 800,
  height: 600,
  format: "webp",
  grayscale: true,
});
```

## Usage (CommonJS)

```js
const { ImageProcessingClient } = require("image-processing-api-sdk");
```

## Build & Test

```bash
npm test
```
