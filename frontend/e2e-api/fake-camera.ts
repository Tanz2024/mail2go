import { writeFileSync } from "node:fs";
import { BarcodeFormat, Code128Reader, QRCodeWriter } from "@zxing/library";

/**
 * Builds a Y4M video for Chromium's fake camera
 * (--use-file-for-fake-video-capture), so scanning tests exercise the real
 * camera → ZXing decode path instead of bypassing it.
 */

const W = 640;
const H = 480;
const WHITE = 235;
const BLACK = 16;

type Painter = (plane: Uint8Array) => void;

function writeY4m(path: string, paint: Painter, frames = 20) {
  const y = new Uint8Array(W * H).fill(WHITE);
  paint(y);
  const chroma = new Uint8Array((W / 2) * (H / 2)).fill(128);
  const header = Buffer.from(`YUV4MPEG2 W${W} H${H} F10:1 Ip A1:1 C420jpeg\n`);
  const frame = Buffer.concat([Buffer.from("FRAME\n"), Buffer.from(y), Buffer.from(chroma), Buffer.from(chroma)]);
  writeFileSync(path, Buffer.concat([header, ...Array.from({ length: frames }, () => frame)]));
}

/** Code 128 (set B) using ZXing's own pattern table. */
function code128Modules(text: string): number[] {
  const P = (Code128Reader as unknown as { CODE_PATTERNS: Int32Array[] }).CODE_PATTERNS;
  const values = [...text].map((c) => c.charCodeAt(0) - 32);
  const START_B = 104;
  const checksum = (START_B + values.reduce((sum, v, i) => sum + v * (i + 1), 0)) % 103;
  const widths: number[] = [];
  for (const code of [START_B, ...values, checksum]) widths.push(...P[code]);
  widths.push(2, 3, 3, 1, 1, 1, 2); // stop pattern
  return widths;
}

export function writeBarcodeVideo(path: string, text: string) {
  const widths = code128Modules(text);
  const modules = widths.reduce((a, b) => a + b, 0) + 20; // quiet zones
  const unit = Math.max(2, Math.floor((W - 40) / modules));
  writeY4m(path, (y) => {
    let x = Math.floor((W - modules * unit) / 2) + 10 * unit;
    widths.forEach((w, i) => {
      if (i % 2 === 0) for (let dx = 0; dx < w * unit; dx++) for (let row = 150; row < 330; row++) y[row * W + x + dx] = BLACK;
      x += w * unit;
    });
  });
}

export function writeQrVideo(path: string, text: string) {
  const matrix = new QRCodeWriter().encode(text, BarcodeFormat.QR_CODE, 300, 300, new Map());
  const ox = (W - matrix.getWidth()) / 2;
  const oy = (H - matrix.getHeight()) / 2;
  writeY4m(path, (y) => {
    for (let my = 0; my < matrix.getHeight(); my++) for (let mx = 0; mx < matrix.getWidth(); mx++) if (matrix.get(mx, my)) y[(oy + my) * W + ox + mx] = BLACK;
  });
}
