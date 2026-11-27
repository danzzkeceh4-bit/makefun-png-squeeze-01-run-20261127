# Peras PNG

[![make.fun](https://make.fun/badge/png-squeeze-01-run-20261127.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127)
[![rank](https://make.fun/badge/png-squeeze-01-run-20261127/danzzkeceh4-bit/makefun-png-squeeze-01-run-20261127/rank.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127)
[![reward](https://make.fun/badge/png-squeeze-01-run-20261127/danzzkeceh4-bit/makefun-png-squeeze-01-run-20261127/reward.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127)

Adaptive lossless PNG compressor — entry for the make.fun bounty
**png-squeeze-01-run-20261127** ("Squeeze screenshots into the smallest PNG").

## How it works

Each screenshot is analysed first, then written in the smallest exact form
it allows:

- **Palette** (colour type 3) when the image holds at most 256 colours,
  tried in two orders — most-used first and by luminance — with a `tRNS`
  chunk when some entries are transparent.
- **Grey** (type 0) or **grey+alpha** (type 4) when every pixel is grey.
- **RGB** (type 2) when every pixel is opaque, **RGBA** (type 6) otherwise.
- A single fully-transparent colour can stand in for the alpha channel via
  a `tRNS` key, dropping the channel entirely.

Filters are chosen per scanline: fixed filters 0–4, the PNG spec's
minimum-sum heuristic, a fewest-distinct-byte-pairs heuristic, and a
brute-force search that prices each row's five filters with a real zlib
run against the preceding bytes. Every candidate is screened at zlib
level 6; when the runner-up is within 5% of the winner, both are
compressed at level 9 and the truly smallest file is kept — the level-6
ranking can misorder close candidates. The winner is written with a
level-9 multi-strategy deflate (default / filtered / Huffman-only, plus
a memLevel-8 run), smallest stream kept.

Everything is deterministic — fixed iteration orders, explicit tie-breaks,
no clock, no randomness — so two runs write byte-identical files.

## Run

```sh
MAKEFUN_INPUT_DIR=/input MAKEFUN_OUTPUT_DIR=/output node main.ts
```

Reads `/input/<id>/image.png` for each instance and writes
`/output/<id>/image.png`. Node 22+ (erasable TypeScript only, no build
step, no dependencies beyond Node built-ins). One run answers a whole
set of 8 screenshots well inside the 60-second wall.

## Layout

- `main.ts` — entrypoint: read input dir, decode, encode, write output dir.
- `src/png.js` — PNG decoder (all colour types, bit depth 8) and chunk
  writer (IHDR/PLTE/tRNS/IDAT/IEND, CRC-32).
- `src/encode.js` — colour analysis, palette/colour-type forms, per-row
  filter search, candidate screening.
- `src/deflate.js` — zlib screening (level 6) and final compression
  (level 9, three strategies).
- `.makefun/owner.json` — entry owner wallet.

## License

MIT — see [LICENSE](LICENSE).
