// Peras PNG — adaptive lossless encoder.
// Per image the encoder analyses the pixels, builds every exact form the
// image can be written in (palette / grey / RGB / RGBA, with a tRNS key
// when a single fully-transparent colour can stand in for the alpha
// channel), screens each form under several per-row filter strategies at
// zlib level 6, and writes the winner with a level-9 multi-strategy
// deflate. Everything is deterministic: fixed iteration orders, explicit
// tie-breaks, no clock, no randomness.

import { deflateBest, deflateRowCost, deflateScreen } from './deflate.js';
import { ihdrOf, pngOf } from './png.js';

// ---------------------------------------------------------------- analysis

// What an RGBA image holds: opaque/grey flags and its colours when <= 256.
function analyse(rgba) {
  const n = rgba.length >>> 2;
  let opaque = true;
  let grey = true;
  const counts = new Map();
  let many = false;
  for (let i = 0, d = 0; i < n; i++, d += 4) {
    const r = rgba[d];
    const g = rgba[d + 1];
    const b = rgba[d + 2];
    const a = rgba[d + 3];
    if (a !== 255) opaque = false;
    if (r !== g || r !== b) grey = false;
    if (!many) {
      // Pack the four bytes into one 32-bit key (little-endian word order).
      const key = (r | (g << 8) | (b << 16) | (a << 24)) >>> 0;
      const seen = counts.get(key);
      if (seen === undefined) {
        if (counts.size === 256) many = true;
        else counts.set(key, 1);
      } else counts.set(key, seen + 1);
    }
  }
  let colours = null;
  if (!many) {
    colours = [...counts.entries()].map(([key, count]) => ({
      r: key & 0xff,
      g: (key >>> 8) & 0xff,
      b: (key >>> 16) & 0xff,
      a: (key >>> 24) & 0xff,
      word: key,
      count,
    }));
  }
  return { opaque, grey, colours };
}

// The one fully-transparent colour value (grey sample, or packed RGB) the
// image may key by tRNS instead of carrying an alpha channel: every
// non-opaque pixel is exactly that colour at alpha 0, and no opaque pixel
// uses the same colour. Null when there is no such value.
function transparentKey(rgba, grey) {
  let key = -1;
  for (let d = 0; d < rgba.length; d += 4) {
    const a = rgba[d + 3];
    if (a === 255) continue;
    if (a !== 0) return null;
    const v = grey ? rgba[d] : (rgba[d] << 16) | (rgba[d + 1] << 8) | rgba[d + 2];
    if (key === -1) key = v;
    else if (key !== v) return null;
  }
  if (key === -1) return null;
  for (let d = 0; d < rgba.length; d += 4) {
    if (rgba[d + 3] !== 255) continue;
    const v = grey ? rgba[d] : (rgba[d] << 16) | (rgba[d + 1] << 8) | rgba[d + 2];
    if (v === key) return null;
  }
  return key;
}

// ------------------------------------------------------------------- forms

const luminance = (c) => 299 * c.r + 587 * c.g + 114 * c.b;

// Palette entries in trial order: transparent entries first (by alpha),
// then by `order` ('count' = most used first, 'luminance' = darkest first).
// Ties break on the packed word so the order is fully deterministic.
function paletteOrder(colours, order) {
  return [...colours].sort((x, y) => {
    const tx = x.a === 255 ? 1 : 0;
    const ty = y.a === 255 ? 1 : 0;
    if (tx !== ty) return tx - ty;
    if (tx === 0 && x.a !== y.a) return x.a - y.a;
    if (order === 'luminance') return luminance(x) - luminance(y) || x.word - y.word;
    return y.count - x.count || x.word - y.word;
  });
}

// A palette form: PLTE bytes, tRNS bytes (or null), and the index samples.
function paletteForm(rgba, colours, order) {
  const entries = paletteOrder(colours, order);
  const index = new Map(entries.map((c, i) => [c.word, i]));
  const plte = new Uint8Array(entries.length * 3);
  let transparent = 0;
  entries.forEach((c, i) => {
    plte[i * 3] = c.r;
    plte[i * 3 + 1] = c.g;
    plte[i * 3 + 2] = c.b;
    if (c.a !== 255) transparent = i + 1;
  });
  const trns = transparent === 0 ? null : Uint8Array.from(entries.slice(0, transparent), (c) => c.a);
  const n = rgba.length >>> 2;
  const indices = new Uint8Array(n);
  for (let i = 0, d = 0; i < n; i++, d += 4) {
    const key = (rgba[d] | (rgba[d + 1] << 8) | (rgba[d + 2] << 16) | (rgba[d + 3] << 24)) >>> 0;
    indices[i] = index.get(key);
  }
  return { colourType: 3, bpp: 1, samples: indices, plte, trns };
}

// Samples of an RGBA image in colour type `ct` (0, 2, 4 or 6).
function samplesOf(rgba, ct) {
  const n = rgba.length >>> 2;
  if (ct === 6) return rgba;
  const ch = ct === 0 ? 1 : ct === 4 ? 2 : 3;
  const out = new Uint8Array(n * ch);
  for (let i = 0, d = 0, s = 0; i < n; i++, d += 4, s += ch) {
    if (ct === 0) out[s] = rgba[d];
    else if (ct === 4) {
      out[s] = rgba[d];
      out[s + 1] = rgba[d + 3];
    } else {
      out[s] = rgba[d];
      out[s + 1] = rgba[d + 1];
      out[s + 2] = rgba[d + 2];
    }
  }
  return out;
}

// Every exact form an image can be written in. A palette form (when the
// image has at most 256 colours) is always tried first; a grey image also
// gets its grey form, and anything else its channel form (with a tRNS key
// when one exists so the alpha channel can be dropped).
function formsOf(rgba) {
  const { opaque, grey, colours } = analyse(rgba);
  const forms = [];
  if (colours !== null) {
    forms.push({ ...paletteForm(rgba, colours, 'count'), filters: [0] });
    forms.push({ ...paletteForm(rgba, colours, 'luminance'), filters: [0, 'minsum', 'brute'] });
    if (!grey) return forms;
  }
  const key = opaque ? null : transparentKey(rgba, grey);
  let ct;
  let trns = null;
  if (grey) {
    ct = opaque || key !== null ? 0 : 4;
    if (key !== null) trns = Uint8Array.of(0, key);
  } else {
    ct = opaque || key !== null ? 2 : 6;
    if (key !== null) trns = Uint8Array.of(0, key >>> 16, 0, (key >>> 8) & 0xff, 0, key & 0xff);
  }
  const bpp = { 0: 1, 2: 3, 4: 2, 6: 4 }[ct];
  forms.push({ colourType: ct, bpp, samples: samplesOf(rgba, ct), plte: null, trns, filters: [0, 1, 2, 3, 4, 'minsum', 'pairs', 'brute'] });
  return forms;
}

// ------------------------------------------------------------------ filters

function paethPredictor(left, above, upLeft) {
  const p = left + above - upLeft;
  const pa = Math.abs(p - left);
  const pb = Math.abs(p - above);
  const pc = Math.abs(p - upLeft);
  if (pa <= pb && pa <= pc) return left;
  if (pb <= pc) return above;
  return upLeft;
}

// Filter one row (type 0..4) from `cur`, with `prev` the row above (null
// for the first row). Writes the filtered bytes into `out` (no filter byte).
function filterRow(type, cur, prev, bpp, out) {
  const n = cur.length;
  for (let x = 0; x < n; x++) {
    const left = x >= bpp ? cur[x - bpp] : 0;
    const up = prev !== null ? prev[x] : 0;
    const upLeft = prev !== null && x >= bpp ? prev[x - bpp] : 0;
    let v;
    if (type === 0) v = cur[x];
    else if (type === 1) v = cur[x] - left;
    else if (type === 2) v = cur[x] - up;
    else if (type === 3) v = cur[x] - ((left + up) >> 1);
    else v = cur[x] - paethPredictor(left, up, upLeft);
    out[x] = v & 0xff;
  }
}

// PNG spec section 12.8 heuristic: sum of the absolute values of the
// filtered bytes read as signed.
function signedSum(row) {
  let s = 0;
  for (let i = 0; i < row.length; i++) {
    const b = row[i];
    s += b > 127 ? 256 - b : b;
  }
  return s;
}

// How many distinct neighbouring byte pairs a filtered row holds.
function pairsOf(row, seen, stamp) {
  let n = 0;
  for (let i = 1; i < row.length; i++) {
    const pair = (row[i - 1] << 8) | row[i];
    if (seen[pair] !== stamp) {
      seen[pair] = stamp;
      n++;
    }
  }
  return n;
}

// Bytes of raw data written before a row that brute force may use as its
// zlib dictionary.
const BRUTE_CONTEXT = 32768;

// Filter `samples` (height rows of width*bpp) by `choice`: a fixed filter
// type for every row, or a per-row strategy ('minsum', 'pairs', 'brute').
// Returns the raw filtered data (filter byte + samples per row).
function filtered(samples, width, height, bpp, choice) {
  const stride = width * bpp;
  const raw = new Uint8Array(height * (stride + 1));
  const trials = [];
  for (let t = 0; t < 5; t++) {
    const row = new Uint8Array(stride + 1);
    row[0] = t;
    trials.push(row);
  }
  const seen = new Uint32Array(65536);
  let stamp = 0;
  for (let y = 0; y < height; y++) {
    const cur = samples.subarray(y * stride, (y + 1) * stride);
    const prev = y === 0 ? null : samples.subarray((y - 1) * stride, y * stride);
    const at = y * (stride + 1);
    if (typeof choice === 'number') {
      raw[at] = choice;
      filterRow(choice, cur, prev, bpp, raw.subarray(at + 1, at + 1 + stride));
      continue;
    }
    // Per-row choice: price all five filters, keep the cheapest, lowest
    // type on a tie.
    const before = raw.subarray(Math.max(0, at - BRUTE_CONTEXT), at);
    let type = 0;
    let best = Infinity;
    for (let t = 0; t < 5; t++) {
      filterRow(t, cur, prev, bpp, trials[t].subarray(1));
      let cost;
      if (choice === 'minsum') cost = signedSum(trials[t].subarray(1));
      else if (choice === 'pairs') cost = pairsOf(trials[t].subarray(1), seen, ++stamp);
      else cost = deflateRowCost(trials[t], before);
      if (cost < best) {
        best = cost;
        type = t;
      }
    }
    raw.set(trials[type], at);
  }
  return raw;
}

// ------------------------------------------------------------ screen + pack

// Bytes a form's PLTE and tRNS chunks add to the file (12 bytes of length,
// type and CRC around each chunk's data).
const chunkBytes = (form) =>
  (form.plte === null ? 0 : 12 + form.plte.length) + (form.trns === null ? 0 : 12 + form.trns.length);

// Screen every form/filter choice at zlib level 6, keep the smallest
// (stream + chunk overhead), then write it with a level-9 multi-strategy
// deflate. The level-6 ranking can misorder close candidates — a fixed
// Paeth stream sometimes wins at level 9 after losing at level 6 — so
// when the runner-up is within 5% of the winner, both are compressed at
// level 9 and the truly smallest file is kept. Returns the complete PNG
// file bytes.
export function encodePng(rgba, width, height) {
  let best = null;
  let runnerUp = null;
  for (const form of formsOf(rgba)) {
    const overhead = chunkBytes(form);
    for (const choice of form.filters) {
      const data = filtered(form.samples, width, height, form.bpp, choice);
      const zlib = deflateScreen(data);
      const bytes = zlib.length + overhead;
      if (best === null || bytes < best.bytes) {
        if (best !== null && (runnerUp === null || best.bytes < runnerUp.bytes)) runnerUp = best;
        best = { form, data, bytes };
      } else if (runnerUp === null || bytes < runnerUp.bytes) {
        runnerUp = { form, data, bytes };
      }
    }
  }
  let winner = best;
  let winnerIdat = deflateBest(best.data);
  let winnerBytes = winnerIdat.length + chunkBytes(best.form);
  if (runnerUp !== null && runnerUp.bytes <= best.bytes * 1.05) {
    const altIdat = deflateBest(runnerUp.data);
    const altBytes = altIdat.length + chunkBytes(runnerUp.form);
    if (altBytes < winnerBytes) {
      winner = runnerUp;
      winnerIdat = altIdat;
      winnerBytes = altBytes;
    }
  }
  const form = winner.form;
  const chunks = [['IHDR', ihdrOf(width, height, form.colourType)]];
  if (form.plte !== null) chunks.push(['PLTE', form.plte]);
  if (form.trns !== null) chunks.push(['tRNS', form.trns]);
  chunks.push(['IDAT', new Uint8Array(winnerIdat)]);
  chunks.push(['IEND', new Uint8Array(0)]);
  return pngOf(chunks);
}
