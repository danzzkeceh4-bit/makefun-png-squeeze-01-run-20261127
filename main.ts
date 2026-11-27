// Peras PNG — adaptive lossless PNG compressor.
// Entry for make.fun png-squeeze-01-run-20261127.
// Reads every instance under MAKEFUN_INPUT_DIR/<id>/image.png and writes
// the squeezed PNG to MAKEFUN_OUTPUT_DIR/<id>/image.png, one run for the
// whole set. Erasable TypeScript only: no type annotations, no enums, no
// parameter properties — plain JavaScript that Node 22 strips natively.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { decodePng } from './src/png.js';
import { encodePng } from './src/encode.js';

const inputDir = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

for (const id of readdirSync(inputDir).sort()) {
  const raw = readFileSync(join(inputDir, id, 'image.png'));
  const image = decodePng(new Uint8Array(raw));
  if (!image.ok) throw new Error(`${id}/image.png: ${image.why}`);
  const png = encodePng(image.rgba, image.width, image.height);
  // The checker leaves an answer over 4 MiB unanswered (0 points), so
  // refuse to write one rather than silently submitting a dead file.
  if (png.length > 4194304) throw new Error(`${id}: squeezed PNG is ${png.length} bytes, over the 4 MiB limit`);
  mkdirSync(join(outputDir, id), { recursive: true });
  writeFileSync(join(outputDir, id, 'image.png'), png);
}
