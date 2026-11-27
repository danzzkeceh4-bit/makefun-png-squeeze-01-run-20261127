// Peras PNG — zlib screening and final compression.
// Two gears: a cheap level-6 pass to rank filter/colour candidates, and a
// level-9 multi-strategy pass that keeps only the smallest stream for the
// winning candidate. Node's zlib is deterministic, so two runs of the same
// input produce byte-identical output.

import { deflateSync, constants } from 'node:zlib';

// Fast screen used while ranking candidates (level 6, default strategy).
export function deflateScreen(data) {
  return deflateSync(data, { level: 6, memLevel: 8, strategy: constants.Z_DEFAULT_STRATEGY });
}

// Final compression: level 9 over three strategies plus a memLevel-8 run
// of the default strategy, smallest stream wins. huffmanOnly is tried
// too — on near-random filtered data it sometimes beats the match-based
// strategies; memLevel 8 occasionally edges out 9 on short inputs.
export function deflateBest(data) {
  let best = null;
  const trials = [
    { level: 9, memLevel: 9, strategy: constants.Z_DEFAULT_STRATEGY },
    { level: 9, memLevel: 9, strategy: constants.Z_FILTERED },
    { level: 9, memLevel: 9, strategy: constants.Z_HUFFMAN_ONLY },
    { level: 9, memLevel: 8, strategy: constants.Z_DEFAULT_STRATEGY },
  ];
  for (const opts of trials) {
    const out = deflateSync(data, opts);
    if (best === null || out.length < best.length) best = out;
  }
  return best;
}

// One filtered row compressed against the bytes written before it, used by
// the per-row brute-force filter search to price a single row's trial.
export function deflateRowCost(rowWithFilterByte, contextBefore) {
  const opts = { level: 4, memLevel: 9, strategy: constants.Z_DEFAULT_STRATEGY };
  if (contextBefore.length > 0) opts.dictionary = contextBefore;
  return deflateSync(rowWithFilterByte, opts).length;
}
