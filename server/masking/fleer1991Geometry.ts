/**
 * 1991 Fleer name plates. Measured 2026-12-09 from CardHedge raw scans for
 * catalog set 49e656e0 (the same host the release job downloads). The search
 * returned 80 raw images: base, variations, Pro-Visions, All Star Team,
 * Second Generation Stars, and Chicago 100 Club.
 *
 * Four fronts. Base, variations, and the error/UER copies print the surname
 * in the top yellow margin. Pro-Visions prints it in a bottom plaque. All
 * Star Team and Second Generation Stars print it vertically on the left.
 * Chicago 100 Club prints it vertically on the right.
 *
 * Top surname ink, percent of that file. The team line under the photo is
 * not the surname:
 *   Jose Canseco #5     1698068040346x287773334240231420  851x1188  y 8–14
 *   Ken Griffey Jr. #450  1677767728040x748860832223592400  774x1051  y 7–14
 *   Nolan Ryan #302     1673013555338x162233619590152200  751x1005  y 12–17
 *   Frank Thomas #138   1680015217275x420443896417615900  816x1096  y 10–16
 * The ink ends as low as 17. The band starts at the top edge and runs to 18,
 * which stays under the mask-band guard's 35% top limit.
 *
 * Bottom surname ink on Pro-Visions:
 *   Bo Jackson #5       1708591650726x109644211586334720  705x1200  y 91–96, plate from 86
 *   Mark McGwire #4     1691792755402x937001962737762300  705x1200  y 90–95, plate from 85
 *   Barry Bonds #1      1677853424138x941423056496885800  705x1200  y 93–97
 * The plate starts as high as 85 and the ink ends as low as 97. The band
 * starts at 85 and runs to the bottom edge. Height 15 stays under the 55%
 * bottom limit.
 *
 * Side surnames, not full width, so the band guard does not score them:
 *   Ken Griffey Jr. All Star Team #7  1714893805269x424450713557663740
 *     vertical text x 2–16
 *   Ken Griffey Jr. / Barry Bonds #710  1637533702453x223466638564571840
 *     vertical text x 4–20
 *   Ryne Sandberg / Andre Dawson #713  1691623752785x473894622810603500
 *     vertical text x 80–94
 * The left region is x 0–22, wide enough for the Second Generation column.
 * The right region is x 78–100.
 *
 * Full-image OCR reads the base surname (Canseco, Ryan, Thomas) and the bake
 * paints only the top band. The Pro-Visions surname is letter-spaced, and the
 * All Star, Second Generation, and Chicago 100 Club surnames are vertical.
 * Those reads do not land inside a plate, so the card stays held instead of
 * painting every plate.
 */
import type { MaskRegion } from "@shared/schema";

export const FLEER_1991_SET_ID = "49e656e0-3762-5113-82b5-1480f1c77541";
export const FLEER_1991_PROFILE_ID = "1991-fleer";

export const FLEER_1991_REGIONS: readonly MaskRegion[] = [
  { xPct: 0, yPct: 0, wPct: 100, hPct: 18, type: "blur", radiusPct: 0 },
  { xPct: 0, yPct: 85, wPct: 100, hPct: 15, type: "blur", radiusPct: 0 },
  { xPct: 0, yPct: 0, wPct: 22, hPct: 100, type: "blur", radiusPct: 0 },
  { xPct: 78, yPct: 0, wPct: 22, hPct: 100, type: "blur", radiusPct: 0 },
];
