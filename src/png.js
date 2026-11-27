// Peras PNG — PNG decoding and chunk writing helpers.
// Written fresh for the make.fun png-squeeze-01-run-20261127 entry.
// Decodes any bit-depth-8, non-interlaced PNG (colour types 0/2/3/4/6)
// into RGBA bytes, and writes minimal PNG files (IHDR/PLTE/tRNS/IDAT/IEND).

import { inflateSync } from 'node:zlib';

// CRC-32 (IEEE polynomial, reflected) built once at load.
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// One PNG chunk: 4-byte length, 4-byte type, data, 4-byte CRC over type+data.
export function chunk(type, data) {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

function paeth(left, above, upLeft) {
  const p = left + above - upLeft;
  const pa = Math.abs(p - left);
  const pb = Math.abs(p - above);
  const pc = Math.abs(p - upLeft);
  if (pa <= pb && pa <= pc) return left;
  if (pb <= pc) return above;
  return upLeft;
}

// Undo the five PNG row filters in place over `raw` (filter byte + samples
// per row). `bpp` is the filter byte distance (bytes per pixel, >= 1).
function unfilter(raw, width, height, bpp) {
  const stride = width * bpp;
  const rowLen = stride + 1;
  for (let y = 0; y < height; y++) {
    const at = y * rowLen;
    const type = raw[at];
    const row = raw.subarray(at + 1, at + 1 + stride);
    const prev = y === 0 ? null : raw.subarray(at - rowLen + 1, at - rowLen + 1 + stride);
    for (let x = 0; x < stride; x++) {
      const left = x >= bpp ? row[x - bpp] : 0;
      const up = prev !== null ? prev[x] : 0;
      const upLeft = prev !== null && x >= bpp ? prev[x - bpp] : 0;
      if (type === 0) {
        // None: bytes already hold the samples.
      } else if (type === 1) {
        row[x] = (row[x] + left) & 0xff;
      } else if (type === 2) {
        row[x] = (row[x] + up) & 0xff;
      } else if (type === 3) {
        row[x] = (row[x] + ((left + up) >> 1)) & 0xff;
      } else if (type === 4) {
        row[x] = (row[x] + paeth(left, up, upLeft)) & 0xff;
      } else {
        return `unknown filter type ${type} on row ${y}`;
      }
    }
  }
  return null;
}

// Decode a PNG buffer into { ok, rgba, width, height } or { ok: false, why }.
// Samples are expanded to 8-bit RGBA; fully transparent pixels keep their
// stored colour exactly (lossless round-trip requirement).
export function decodePng(buf) {
  for (let i = 0; i < 8; i++) if (buf[i] !== SIGNATURE[i]) return { ok: false, why: 'bad PNG signature' };
  let pos = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colourType = 0;
  let interlace = 0;
  let plte = null;
  let trns = null;
  const idatParts = [];
  while (pos + 8 <= buf.length) {
    const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    const len = view.getUint32(pos);
    const type = String.fromCharCode(buf[pos + 4], buf[pos + 5], buf[pos + 6], buf[pos + 7]);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      width = view.getUint32(pos + 8);
      height = view.getUint32(pos + 12);
      bitDepth = data[8];
      colourType = data[9];
      interlace = data[12];
    } else if (type === 'PLTE') {
      plte = data;
    } else if (type === 'tRNS') {
      trns = data;
    } else if (type === 'IDAT') {
      idatParts.push(data);
    } else if (type === 'IEND') {
      break;
    }
    pos += 12 + len;
  }
  if (width === 0 || height === 0) return { ok: false, why: 'missing IHDR' };
  if (bitDepth !== 8) return { ok: false, why: `bit depth ${bitDepth} unsupported` };
  if (interlace !== 0) return { ok: false, why: 'interlaced PNG unsupported' };
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[colourType];
  if (channels === undefined) return { ok: false, why: `colour type ${colourType} unsupported` };
  const total = idatParts.reduce((s, p) => s + p.length, 0);
  const idat = new Uint8Array(total);
  let off = 0;
  for (const p of idatParts) {
    idat.set(p, off);
    off += p.length;
  }
  let raw;
  try {
    raw = inflateSync(idat);
  } catch (e) {
    return { ok: false, why: `inflate failed: ${e.message}` };
  }
  const stride = width * channels;
  if (raw.length !== height * (stride + 1)) {
    return { ok: false, why: `inflated size ${raw.length}, expected ${height * (stride + 1)}` };
  }
  const why = unfilter(raw, width, height, channels);
  if (why !== null) return { ok: false, why };

  const n = width * height;
  const rgba = new Uint8Array(n * 4);
  // Samples live behind each row's filter byte: row y starts at
  // y * (stride + 1), samples at +1.
  for (let y = 0; y < height; y++) {
    const rowBase = y * (stride + 1) + 1;
    for (let x = 0; x < width; x++) {
      const s = rowBase + x * channels;
      const d = (y * width + x) * 4;
      if (colourType === 0) {
        const g = raw[s];
        rgba[d] = g;
        rgba[d + 1] = g;
        rgba[d + 2] = g;
        rgba[d + 3] = trns !== null && trns.length >= 2 && g === ((trns[0] << 8) | trns[1]) ? 0 : 255;
      } else if (colourType === 2) {
        rgba[d] = raw[s];
        rgba[d + 1] = raw[s + 1];
        rgba[d + 2] = raw[s + 2];
        rgba[d + 3] =
          trns !== null && trns.length >= 6 &&
          rgba[d] === ((trns[0] << 8) | trns[1]) &&
          rgba[d + 1] === ((trns[2] << 8) | trns[3]) &&
          rgba[d + 2] === ((trns[4] << 8) | trns[5])
            ? 0
            : 255;
      } else if (colourType === 3) {
        const idx = raw[s];
        rgba[d] = plte[idx * 3];
        rgba[d + 1] = plte[idx * 3 + 1];
        rgba[d + 2] = plte[idx * 3 + 2];
        rgba[d + 3] = trns !== null && idx < trns.length ? trns[idx] : 255;
      } else if (colourType === 4) {
        rgba[d] = raw[s];
        rgba[d + 1] = rgba[d];
        rgba[d + 2] = rgba[d];
        rgba[d + 3] = raw[s + 1];
      } else {
        rgba[d] = raw[s];
        rgba[d + 1] = raw[s + 1];
        rgba[d + 2] = raw[s + 2];
        rgba[d + 3] = raw[s + 3];
      }
    }
  }
  return { ok: true, rgba, width, height };
}

// IHDR chunk payload for a bit-depth-8, non-interlaced image.
export function ihdrOf(width, height, colourType) {
  const data = new Uint8Array(13);
  const view = new DataView(data.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  data[8] = 8; // bit depth
  data[9] = colourType;
  data[10] = 0; // compression
  data[11] = 0; // filter method
  data[12] = 0; // no interlace
  return data;
}

// Assemble a complete PNG file from its chunks (only IHDR/PLTE/tRNS/IDAT/IEND).
export function pngOf(chunks) {
  const parts = [new Uint8Array(SIGNATURE)];
  for (const [type, data] of chunks) parts.push(chunk(type, data));
  const total = parts.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}
