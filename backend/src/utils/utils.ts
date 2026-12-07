import crypto from 'crypto'
import sharp from 'sharp'
import { execFile } from 'child_process'
import { promisify } from 'util'
import path from 'path'
import fs from 'fs'
import os from 'os'

const execFileAsync = promisify(execFile)

export const MAX_IMAGE_DIMENSION = 4096;

export class TransformValidationError extends Error {
    statusCode: number;
    code: string;

    constructor(message: string, code = "INVALID_TRANSFORM_PARAMS") {
        super(message);
        this.name = "TransformValidationError";
        this.statusCode = 400;
        this.code = code;
    }
}

export const getRandomImageName = (bytes = 32) => crypto.randomBytes(bytes).toString('hex');

export const applyTransformations = async (imageBuffer: Buffer, transformations: any) => {
    const initialMetadata = await sharp(imageBuffer).metadata()

    const {
        resize,
        crop,
        rotate,
        format,
        filters,
        remove_bg
    } = transformations || {}

    // [WHY]: Applying rotate() first ensures subsequent crop coordinates and AI background
    //        segmentation operate on the upright image orientation matching the UI preview.
    //        Materializing an intermediate lossless PNG avoids Sharp/libvips single-pipeline
    //        extract-before-rotate ordering quirks and prevents double-JPEG compression loss.
    // [HOW]: If rotate is a non-zero finite angle, rotate `imageBuffer` first and re-read metadata
    //        so `imgWidth`/`imgHeight` reflect the oriented canvas before crop validation.
    // [INVARIANTS/WHEN]: `imgWidth` and `imgHeight` always match the oriented dimensions seen by crop.
    if (rotate !== undefined) {
        const angle = Number(rotate)
        if (Number.isFinite(angle) && angle % 360 !== 0) {
            imageBuffer = await sharp(imageBuffer)
                .rotate(angle)
                .png({ compressionLevel: 1 })
                .toBuffer()
        }
    }

    if (remove_bg === true) {
        const tmpDir = os.tmpdir()
        // [WHY]: Using Date.now() for temp filenames collides when two remove_bg requests arrive
        //        within the same millisecond, corrupting or overwriting each other's image buffers.
        // [HOW]: Generate a CSPRNG UUID v4 via crypto.randomUUID() per invocation for input/output paths.
        // [INVARIANTS/WHEN]: Each concurrent rembg subprocess owns isolated temp files, unlinked in finally.
        const jobId = crypto.randomUUID()
        const tmpInput = path.join(tmpDir, `rembg_in_${jobId}.png`)
        const tmpOutput = path.join(tmpDir, `rembg_out_${jobId}.png`)
        try {
            await fs.promises.writeFile(tmpInput, imageBuffer)

            const scriptPath = path.resolve(process.cwd(), 'scripts/remove_bg.py')
            const pythonBin = process.env.PYTHON_BIN || 'python'
            await execFileAsync(pythonBin, [scriptPath, tmpInput, tmpOutput], {
                timeout: 120_000
            })

            imageBuffer = await fs.promises.readFile(tmpOutput)
        } catch (err) {
            throw new Error("Background removal failed: " + err);
        } finally {
            fs.promises.unlink(tmpInput).catch(() => {})
            fs.promises.unlink(tmpOutput).catch(() => {})
        }
    }

    if (!imageBuffer || imageBuffer.length === 0) {
        throw new Error("Invalid image buffer")
    }

    const orientedMetadata = await sharp(imageBuffer).metadata()
    const imgWidth = orientedMetadata.width ?? 0
    const imgHeight = orientedMetadata.height ?? 0

    let image = sharp(imageBuffer)

    if (crop) {
        const width = Number(crop.width)
        const height = Number(crop.height)
        const x = Number(crop.x)
        const y = Number(crop.y)

        // [WHY]: Sharp's extract() throws an unhandled libvips error when coordinates exceed
        //        image dimensions or are non-integers, which previously surfaced as HTTP 500.
        // [HOW]: Enforce integer bounds against oriented metadata dimensions and throw a typed
        //        TransformValidationError (HTTP 400) when invalid.
        // [INVARIANTS/WHEN]: Only strictly in-bounds positive integer rectangles reach sharp.extract().
        if (
            Number.isInteger(width) &&
            Number.isInteger(height) &&
            Number.isInteger(x) &&
            Number.isInteger(y) &&
            width > 0 &&
            height > 0 &&
            x >= 0 &&
            y >= 0 &&
            x + width <= imgWidth &&
            y + height <= imgHeight
        ) {
            image = image.extract({
                left: x,
                top: y,
                width,
                height
            })
        } else {
            throw new TransformValidationError(
                `Invalid crop dimensions for image (${imgWidth}x${imgHeight})`,
                "INVALID_CROP_DIMENSIONS",
            )
        }
    }

    if (resize) {
        const width = resize.width !== undefined ? Number(resize.width) : undefined
        const height = resize.height !== undefined ? Number(resize.height) : undefined

        // [WHY]: Unbounded resize dimensions (e.g. w=1000000) cause Sharp/libvips to allocate
        //        excessive memory and risk OOM DoS on the backend process.
        // [HOW]: Enforce 1..MAX_IMAGE_DIMENSION (4096px) on provided width/height before resize().
        // [INVARIANTS/WHEN]: Any defined dimension is a finite integer within [1, 4096].
        if (
            (width !== undefined && (!Number.isInteger(width) || width < 1 || width > MAX_IMAGE_DIMENSION)) ||
            (height !== undefined && (!Number.isInteger(height) || height < 1 || height > MAX_IMAGE_DIMENSION))
        ) {
            throw new TransformValidationError(
                `Resize dimensions must be integers between 1 and ${MAX_IMAGE_DIMENSION}px`,
                "INVALID_DIMENSIONS",
            )
        }

        if (width !== undefined || height !== undefined) {
            image = image.resize(width, height)
        }
    }

    if (filters?.grayscale === true) {
        image = image.grayscale()
    }

    if (filters?.sepia === true) {
        image = image
            .modulate({ saturation: 0.5 })
            .tint({ r: 112, g: 66, b: 20 })
    }

    let outputFormat = initialMetadata.format || "jpeg"

    if (remove_bg === true && !format) {
        outputFormat = "png"
    }

    if (format) {
        const f = format.toLowerCase()

        if (["jpeg", "jpg", "png", "webp"].includes(f)) {
            outputFormat = f === "jpg" ? "jpeg" : f
        }
    }

    if (outputFormat === "jpeg") {
        image = image.jpeg({ quality: 80 })
    } else if (outputFormat === "png") {
        image = image.png()
    } else if (outputFormat === "webp") {
        image = image.webp()
    }

    const finalBuffer = await image.toBuffer()

    return { finalBuffer, outputFormat }
}

function toNormalizedNumber(value: unknown): number | null {
    if (value === undefined || value === null || value === "") {
        return null
    }
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : null
}

function toNormalizedFormat(value: unknown): string | null {
    if (typeof value !== "string" || value.trim() === "") {
        return null
    }
    const lower = value.trim().toLowerCase()
    return lower === "jpg" ? "jpeg" : lower
}

export function normalizeTransformations(t: any) {
    // [WHY]: Query params arrive as strings ("0800", "JPG") while defaults/programmatic calls pass
    //        numbers or booleans. Unnormalized JSON serialization duplicates S3/Redis cache entries.
    // [HOW]: Coerce numeric params with Number(), canonicalize `jpg`->`jpeg` lowercase, and normalize
    //        boolean flags (`grayscale`, `sepia`, `remove_bg`) to strict booleans.
    // [INVARIANTS/WHEN]: Semantically identical transformation objects always yield the same SHA-256 hash.
    const source = t || {}
    return {
        resize: source.resize
            ? {
                width: toNormalizedNumber(source.resize.width),
                height: toNormalizedNumber(source.resize.height),
            }
            : null,

        crop: source.crop
            ? {
                width: toNormalizedNumber(source.crop.width),
                height: toNormalizedNumber(source.crop.height),
                x: toNormalizedNumber(source.crop.x),
                y: toNormalizedNumber(source.crop.y),
            }
            : null,

        rotate: toNormalizedNumber(source.rotate),
        format: toNormalizedFormat(source.format),

        filters: {
            grayscale: Boolean(source.filters?.grayscale),
            sepia: Boolean(source.filters?.sepia),
        },

        remove_bg: Boolean(source.remove_bg),
    }
}

export function generateHash(versionId: string, transformations: any) {
    const hash = crypto
        .createHash("sha256")
        .update(JSON.stringify({
            key: versionId,
            transformations: normalizeTransformations(transformations)
        }))
        .digest("hex")
    return `cache/${hash}`
}