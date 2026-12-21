# Template Font Files

All personalizer template fonts live in this directory and are validated by `pnpm catalog:validate`.
Both the browser preview and the server print-file builder measure real glyph advance widths from these files via `opentype.js`, and `@resvg/resvg-js` renders print PNGs directly from the `.ttf` binaries.

## Included Open Font License (OFL) Fonts

- `great-vibes.ttf` / `great-vibes.woff2` — Great Vibes (SIL Open Font License 1.1)
- `playfair-display.ttf` / `playfair-display.woff2` — Playfair Display (SIL Open Font License 1.1)
- `caveat.ttf` / `caveat.woff2` — Caveat (SIL Open Font License 1.1)
- `dm-sans.ttf` / `dm-sans.woff2` — DM Sans (SIL Open Font License 1.1)
