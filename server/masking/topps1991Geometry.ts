/**
 * 1991 Topps name plates. Measured 2026-12-08 from CardHedge raw scans for
 * catalog set 14f17bb7 (the same host the release job downloads).
 *
 * Two fronts. Most base cards, Tiffany, and Desert Shield print the player
 * name in a horizontal bar under the team ribbon. Some base cards print it
 * vertically in the right border, and the bottom bar is only the position
 * letter. All-Star cards use a taller horizontal bar. Record Breaker shares
 * those fronts; one catalog file (Nolan Ryan #6) is stored upside down.
 *
 * Bottom name ink, percent of that file:
 *   Don Mattingly #100  1642995087747x130521088800666700  350x495   y 87.3–95.2
 *   Dennis Eckersley #250 1642995085883x659463915835007500 498x695  y 87.9–90.8
 *   Chipper Jones #333  1642995153701x832781858334635500  751x1037  y 95.4–96.9
 *   Ken Griffey Jr. #790 1642995091118x861306724119630400 791x1055  y 93.6–97.4
 *   Ken Griffey Jr. All-Star #392 1642995157783x304031524241059600 824x1128
 *     y 88.7–94.3
 * The ink starts as high as 87.3. Below it is the white border, not the photo.
 * The mask-band guard rejects a full-width band that ends more than 3 points
 * short of the bottom, so the band starts at 86 and runs to the bottom edge.
 *
 * Side name, seen on:
 *   Nolan Ryan #1 1642995118171x716839429535624800
 *   Roger Clemens Tiffany #530 1704496306708x332740251090681860
 *   Nolan Ryan Desert Shield #1 1635212649432x489097203934036000
 * The surname is in the right border. That strip is x 86 through the right
 * edge. It is not full width, so the band guard does not score it as a plaque.
 * OCR still has to read the surname inside one of these plates.
 */
import type { MaskRegion } from "@shared/schema";

export const TOPPS_1991_SET_ID = "14f17bb7-a697-5080-9ec5-381c6d7e15ce";
export const TOPPS_1991_PROFILE_ID = "1991-topps";

export const TOPPS_1991_REGIONS: readonly MaskRegion[] = [
  { xPct: 0, yPct: 86, wPct: 100, hPct: 14, type: "blur", radiusPct: 0 },
  { xPct: 86, yPct: 0, wPct: 14, hPct: 100, type: "blur", radiusPct: 0 },
];
