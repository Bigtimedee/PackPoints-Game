/**
 * 1988 Fleer name plates. Measured 2026-12-08 from CardHedge raw scans for
 * catalog set cc78d8df (the same host the release job downloads).
 *
 * Four fronts. Base, Glossy, and Update print the surname in the top-left
 * white margin. All-Star, Headliners, Record Setters, Baseball's Best, and
 * the horizontal Superstar Specials print it in a bottom plaque. One
 * Superstar Special prints it vertically in a left strip. Major League
 * Prospects prints it vertically in a right strip.
 *
 * Top surname ink, percent of that file. The position word under the name
 * is not the surname:
 *   Mark Wasinger #100  1704390676503x178844440689115140  705x1200  y 6.5–12
 *   Bo Jackson #260     1674524641142x478130210008465400  747x1022  y 8–12.5
 *   Tom Glavine Glossy #539  1679028121346x481933807559639000  700x1050  y 6–11
 *   Barry Bonds #322    1714930150679x415729850191183900  864x1188  y 9.5–13.5
 *   Mike Smithson Update U-9  1704300032851x913276591011266600  700x1050  y 7–12
 *   Nolan Ryan #455     1714236342639x137018012161015800  498x694   y 7.5–11.5
 * The ink starts as high as 6 and ends as low as 13.5. The band starts at the
 * top edge and runs to 16, which clears the mask-band guard's 35% top limit.
 *
 * Bottom surname ink:
 *   Matt Nokes All-Star #1  1704292307373x116829275433467900  y 92–94
 *   Mark McGwire Headliners #2  1765039194679x924198729734160400  y 90–95
 *   Mark McGwire Record Setter #629  1713978995948x967717284969185300  y 90–92
 *   Roger Clemens Record Setters #10  1789772772179x610987044945373200  y 86–90
 *   Ozzie Smith / Ryne Sandberg #628  1665783604208x969220336844800000  y 94–96
 *   George Bell / Pedro Guerrero #623  1704300299822x700029554049941500  y 90–93
 *   Bret Saberhagen / Mike Witt / Jack Morris #626  1724861817096x962770991985983500  y 86–90
 *   Roger Clemens Baseball's Best #4  1723478951547x490973463499505660  y 90–94
 * The highest of those lines starts at 86. A full-width band that ends more
 * than 3 points short of the bottom is mask_band_misplaced, so the band
 * starts at 82 and runs to the bottom edge. Height 18 stays under the 55%
 * bottom limit. It is not the default 46% slab.
 *
 * Side surnames, not full width, so the band guard does not score them:
 *   Mark McGwire / Jose Canseco #624  1669053733903x368975224130764800
 *     left blue strip, text x 8–14
 *   Chris Gwynn / Peter Smith #647  1699538927406x330382489337987100
 *     right orange strip, text x 86–96
 * The left region is x 0–18. The right region is x 82–100.
 *
 * Ozzie Smith World Series #4 (1778858076216x406540296188067840, 1556x2182)
 * prints "THE WIZARD" and not the surname. That card stays on the surname
 * check. The checklist cards are not a name plate.
 */
import type { MaskRegion } from "@shared/schema";

export const FLEER_1988_SET_ID = "cc78d8df-0502-5876-aab4-5d6a49f72899";
export const FLEER_1988_PROFILE_ID = "1988-fleer";

export const FLEER_1988_REGIONS: readonly MaskRegion[] = [
  { xPct: 0, yPct: 0, wPct: 100, hPct: 16, type: "blur", radiusPct: 0 },
  { xPct: 0, yPct: 82, wPct: 100, hPct: 18, type: "blur", radiusPct: 0 },
  { xPct: 0, yPct: 0, wPct: 18, hPct: 100, type: "blur", radiusPct: 0 },
  { xPct: 82, yPct: 0, wPct: 18, hPct: 100, type: "blur", radiusPct: 0 },
];
