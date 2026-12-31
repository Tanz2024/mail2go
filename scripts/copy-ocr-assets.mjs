/**
 * Copies the label reader's engine and English language data from node_modules into the web app
 * (frontend/public/ocr), so reading a parcel label never contacts another host. Runs before dev and build.
 */
import { copyFileSync, mkdirSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(path.join(root, "package.json"));
const dir = (name) => path.dirname(require.resolve(`${name}/package.json`));
const target = path.join(root, "frontend/public/ocr");
mkdirSync(target, { recursive: true });

const engine = dir("tesseract.js"), core = dir("tesseract.js-core"), data = dir("@tesseract.js-data/eng");
const files = [
  [engine, "dist/worker.min.js"],
  [engine, "dist/worker.min.js.LICENSE.txt"],
  ...["", "-simd", "-relaxedsimd"].map((variant) => [core, `tesseract-core${variant}-lstm.wasm.js`]),
  [core, "LICENSE", "tesseract-core.LICENSE.txt"],
  [data, "4.0.0_best_int/eng.traineddata.gz"],
];
let bytes = 0;
for (const [from, file, name = path.basename(file)] of files) {
  copyFileSync(path.join(from, file), path.join(target, name));
  bytes += statSync(path.join(target, name)).size;
}
console.log(`Label reader: ${files.length} files (${(bytes / 1e6).toFixed(1)} MB) in frontend/public/ocr`);
