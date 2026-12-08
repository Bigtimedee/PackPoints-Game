/**
 * 1988 Donruss name bar. Measured 2026-12-08 from the checklist scans the
 * release job fetches (CardHedge `image` on bubble crop/resize, and the public
 * card-images bucket). Same bytes as `downloadMaskSource`.
 *
 * Method: inner 18–82% of the width, longest run of rows where more than 35%
 * of sampled pixels are the red name bar (R>150 and R exceeds G and B by 60).
 * Base scans, as a percent of that file:
 *   Keith Moreland #201  y 84.1–93.0  (h 8.9)
 *   George Brett #102    y 86.5–94.8  (h 8.3)
 *   Mike Scioscia #106   y 84.5–93.0  (h 8.5)
 *   Roger Clemens #51    y 85.8–94.4  (h 8.6)
 *   Bud Black #301       y 82.4–91.0  (h 8.6)
 *   Ron Gant #654        y 86.7–94.8  (h 8.2)
 * The bar is 8.2–8.9% tall. Its position shifts with the scanner mat, so the
 * union of those runs is y 82.4–94.8. The scan below that ink is the white
 * card border and the mat, not the photo.
 * The mask-band guard (maskBandLimit.ts) treats a full-width band that ends
 * more than 3 points short of the bottom edge as mask_band_misplaced. A band
 * ending at 95 fails that check and the bake returns null, which prepare
 * records as mask_refused. The band therefore starts at the measured top of
 * the ink (82) and runs to the bottom edge: yPct 82, hPct 18. It is not the
 * default 46% slab.
 *
 * Diamond Kings #1 Mark McGwire, same red-pixel method, is a gold plaque at
 * y 87.9–94.2. That plaque sits inside this band. OCR still has to read the
 * surname inside the band; the band is not accepted on its own.
 */
import type { MaskRegion } from "@shared/schema";

export const DONRUSS_1988_SET_ID = "f690058c-3bde-51d4-a4e5-057b5d45478a";
export const DONRUSS_1988_PROFILE_ID = "1988-donruss";

export const DONRUSS_1988_REGIONS: readonly MaskRegion[] = [
  { xPct: 0, yPct: 82, wPct: 100, hPct: 18, type: "blur", radiusPct: 0 },
];
