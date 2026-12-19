import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const sdkRoot = path.resolve(__dirname, "..");
const distDir = path.join(sdkRoot, "dist");

// Resolve tsc from sdk/node_modules or sibling backend/node_modules
const localTsc = path.join(sdkRoot, "node_modules", "typescript", "bin", "tsc");
const backendTsc = path.resolve(sdkRoot, "..", "backend", "node_modules", "typescript", "bin", "tsc");
const tscBin = fs.existsSync(localTsc) ? localTsc : backendTsc;

if (!fs.existsSync(tscBin)) {
  throw new Error("TypeScript compiler (tsc) not found in sdk/node_modules or backend/node_modules.");
}

fs.rmSync(distDir, { recursive: true, force: true });

execFileSync(process.execPath, [tscBin, "-p", "tsconfig.esm.json"], {
  cwd: sdkRoot,
  stdio: "inherit",
});
execFileSync(process.execPath, [tscBin, "-p", "tsconfig.cjs.json"], {
  cwd: sdkRoot,
  stdio: "inherit",
});

fs.writeFileSync(path.join(distDir, "esm", "package.json"), JSON.stringify({ type: "module" }, null, 2));
fs.writeFileSync(path.join(distDir, "cjs", "package.json"), JSON.stringify({ type: "commonjs" }, null, 2));
