import crypto from 'crypto'
import sharp from 'sharp'
import { ChildProcessWithoutNullStreams, spawn } from 'child_process'
import readline from 'readline'
import path from 'path'
import fs from 'fs'
import os from 'os'

class PersistentRembgWorker {
    private proc: ChildProcessWithoutNullStreams | null = null;
    private queue: Array<{
        input: string;
        output: string;
        resolve: () => void;
        reject: (err: Error) => void;
    }> = [];
    private current: {
        resolve: () => void;
        reject: (err: Error) => void;
    } | null = null;

    private ensureProcess() {
        if (this.proc && !this.proc.killed) return;
        const scriptPath = path.resolve(process.cwd(), 'scripts/remove_bg_worker.py');
        const pythonBin = process.env.PYTHON_BIN || 'python';
        this.proc = spawn(pythonBin, [scriptPath], { stdio: ['pipe', 'pipe', 'pipe'] });
        this.proc.stderr.on('data', (chunk) => {
            console.error('[rembg]', chunk.toString().trim());
        });

        const rl = readline.createInterface({ input: this.proc.stdout });
        rl.on('line', (line) => {
            const active = this.current;
            this.current = null;
            if (active) {
                try {
                    const parsed = JSON.parse(line);
                    if (parsed.ok) active.resolve();
                    else active.reject(new Error(parsed.error || 'rembg worker error'));
                } catch (e: any) {
                    active.reject(new Error(`Invalid rembg worker output: ${e?.message || line}`));
                }
            }
            this.flush();
        });

        this.proc.on('exit', (code) => {
            this.proc = null;
            if (this.current) {
                this.current.reject(new Error(`rembg worker exited with code ${code}`));
                this.current = null;
            }
            this.flush();
        });
    }

    private flush() {
        if (this.current || this.queue.length === 0) return;
        this.ensureProcess();
        const next = this.queue.shift()!;
        this.current = { resolve: next.resolve, reject: next.reject };
        this.proc!.stdin.write(JSON.stringify({ input: next.input, output: next.output }) + '\n');
    }

    run(input: string, output: string): Promise<void> {
        return new Promise((resolve, reject) => {
            this.queue.push({ input, output, resolve, reject });
            this.flush();
        });
    }
}

const rembgWorker = new PersistentRembgWorker();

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

const FORMAT_ENCODERS: Record<string, (img: sharp.Sharp) => sharp.Sharp> = {
    jpeg: (img) => img.jpeg({ quality: 80 }),
    png: (img) => img.png(),
    webp: (img) => img.webp(),
};

interface TransformContext {
    buffer: Buffer;
    image?: sharp.Sharp;
    transformations: any;
    initialFormat?: string;
    outputFormat: string;
}

type TransformStep = (ctx: TransformContext) => Promise<TransformContext> | TransformContext;

function resolveOutputFormat(transformations: any, fallbackFormat?: string): string {
    const inferred = fallbackFormat?.replace(/^image\//i, "").toLowerCase();
    let outputFormat =
        inferred && ["jpeg", "jpg", "png", "webp"].includes(inferred)
            ? inferred === "jpg"
                ? "jpeg"
                : inferred
            : "jpeg";

    if (transformations?.remove_bg === true && !transformations?.format) {
        outputFormat = "png";
    }

    if (transformations?.format) {
        const f = String(transformations.format).toLowerCase();
        if (["jpeg", "jpg", "png", "webp"].includes(f)) {
            outputFormat = f === "jpg" ? "jpeg" : f;
        }
    }

    return outputFormat;
}

function applyCommonSharpOps(image: sharp.Sharp, transformations: any, outputFormat: string): sharp.Sharp {
    const { resize, filters } = transformations || {};

    if (resize) {
        const width = resize.width !== undefined ? Number(resize.width) : undefined;
        const height = resize.height !== undefined ? Number(resize.height) : undefined;
        if (
            (width !== undefined && (!Number.isInteger(width) || width < 1 || width > MAX_IMAGE_DIMENSION)) ||
            (height !== undefined && (!Number.isInteger(height) || height < 1 || height > MAX_IMAGE_DIMENSION))
        ) {
            throw new TransformValidationError(
                `Resize dimensions must be integers between 1 and ${MAX_IMAGE_DIMENSION}px`,
                "INVALID_DIMENSIONS",
            );
        }
        if (width !== undefined || height !== undefined) {
            image = image.resize(width, height);
        }
    }

    if (filters?.grayscale === true) {
        image = image.grayscale();
    }

    if (filters?.sepia === true) {
        image = image.modulate({ saturation: 0.5 }).tint({ r: 112, g: 66, b: 20 });
    }

    const encode = FORMAT_ENCODERS[outputFormat] ?? FORMAT_ENCODERS.jpeg;
    return encode(image);
}

const rotateStep: TransformStep = async (ctx) => {
    const rotate = ctx.transformations?.rotate;
    if (rotate !== undefined) {
        const angle = Number(rotate);
        if (Number.isFinite(angle) && angle % 360 !== 0) {
            ctx.buffer = await sharp(ctx.buffer)
                .rotate(angle)
                .png({ compressionLevel: 1 })
                .toBuffer();
        }
    }
    return ctx;
};

const removeBgStep: TransformStep = async (ctx) => {
    if (ctx.transformations?.remove_bg !== true) return ctx;

    const tmpDir = os.tmpdir();
    const jobId = crypto.randomUUID();
    const tmpInput = path.join(tmpDir, `rembg_in_${jobId}.png`);
    const tmpOutput = path.join(tmpDir, `rembg_out_${jobId}.png`);
    try {
        await fs.promises.writeFile(tmpInput, ctx.buffer);
        await rembgWorker.run(tmpInput, tmpOutput);
        ctx.buffer = await fs.promises.readFile(tmpOutput);
    } catch (err) {
        throw new Error("Background removal failed: " + err);
    } finally {
        fs.promises.unlink(tmpInput).catch(() => {});
        fs.promises.unlink(tmpOutput).catch(() => {});
    }

    if (!ctx.buffer || ctx.buffer.length === 0) {
        throw new Error("Invalid image buffer");
    }
    return ctx;
};

const cropStep: TransformStep = async (ctx) => {
    ctx.image = sharp(ctx.buffer);
    const crop = ctx.transformations?.crop;
    if (!crop) return ctx;

    const orientedMetadata = await sharp(ctx.buffer).metadata();
    const imgWidth = orientedMetadata.width ?? 0;
    const imgHeight = orientedMetadata.height ?? 0;

    const width = Number(crop.width);
    const height = Number(crop.height);
    const x = Number(crop.x);
    const y = Number(crop.y);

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
        ctx.image = ctx.image.extract({ left: x, top: y, width, height });
        return ctx;
    }

    throw new TransformValidationError(
        `Invalid crop dimensions for image (${imgWidth}x${imgHeight})`,
        "INVALID_CROP_DIMENSIONS",
    );
};

const commonSharpStep: TransformStep = (ctx) => {
    ctx.outputFormat = resolveOutputFormat(ctx.transformations, ctx.initialFormat);
    ctx.image = applyCommonSharpOps(ctx.image ?? sharp(ctx.buffer), ctx.transformations, ctx.outputFormat);
    return ctx;
};

const TRANSFORM_PIPELINE: TransformStep[] = [
    rotateStep,
    removeBgStep,
    cropStep,
    commonSharpStep,
];

export const applyTransformations = async (imageBuffer: Buffer, transformations: any) => {
    const initialMetadata = await sharp(imageBuffer).metadata();
    let ctx: TransformContext = {
        buffer: imageBuffer,
        transformations: transformations || {},
        initialFormat: initialMetadata.format,
        outputFormat: "jpeg",
    };

    for (const step of TRANSFORM_PIPELINE) {
        ctx = await step(ctx);
    }

    const finalBuffer = await ctx.image!.toBuffer();
    return { finalBuffer, outputFormat: ctx.outputFormat };
}

/**
 * Builds a streaming Sharp transform pipeline for operations that don't require full-buffer
 * metadata pre-checks (`crop`) or external disk subprocesses (`remove_bg`).
 */
export function createTransformStream(
    transformations: any,
    sourceContentType?: string,
) {
    let image = sharp();
    const rotate = transformations?.rotate;
    if (rotate !== undefined) {
        const angle = Number(rotate);
        if (Number.isFinite(angle) && angle % 360 !== 0) {
            image = image.rotate(angle);
        }
    }

    const outputFormat = resolveOutputFormat(transformations, sourceContentType);
    const transformStream = applyCommonSharpOps(image, transformations, outputFormat);
    return { transformStream, outputFormat };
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