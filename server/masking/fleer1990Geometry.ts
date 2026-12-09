/**
 * 1990 Fleer name plates. Measured 2026-12-09 from CardHedge raw scans for
 * catalog set 7bb0e667 (the same host the release job downloads).
 *
 * Two fronts. Base, Canadian, All-Stars, League Standouts, Soaring Stars,
 * Players of the Decade, World Series, and the horizontal Superstar Specials
 * print the surname in a bottom banner. Major League Prospects prints it
 * vertically in the left border.
 *
 * Bottom surname ink, percent of that file:
 *   Lance Blankenship #1  1682875293834x338465551983575040  705x1200  y 84–90
 *   Ken Griffey Jr. #513  1651539011114x518210654154522600  729x1010  y 86–92
 *   Barry Bonds #461      1616257964053x553201545627828200  726x1054  y 86–92
 *   Bo Jackson #110       1682179804293x422114032417767400  841x1188  bottom banner
 *   Ken Griffey Jr. Soaring Stars #6  1692246144757x363327586014855200  y 86–90
 *   Ken Griffey Jr. All-Stars #14  1761588677767x419954479039250400  y 88–94
 *   Bo Jackson All-Stars #20  1617682666927x436131892992933900  bottom name box
 *   Wade Boggs League Standouts #5  1665709417449x439788346638336000  y 88–94
 *   Dale Murphy Players of the Decade #623  1682601226508x788113314144845800  y 90–94
 *   Rickey Henderson World Series #11  1699537786693x964186987325030400  y 88–92
 *   Don Mattingly / Mark McGwire #638  1682570400816x314849819384872960  y 88–92
 *   Wade Boggs / Mike Greenwell #632  1682571950212x385563314968854500  y 88–94
 *   Ken Griffey Jr. Canadian #513  1692924896255x201440451797712900  same bottom banner
 * The highest of those lines starts at 84. A full-width band that ends more
 * than 3 points short of the bottom is mask_band_misplaced, so the band
 * starts at 82 and runs to the bottom edge. Height 18 stays under the 55%
 * bottom limit. It is not the default 46% slab.
 *
 * Left surname, not full width, so the band guard does not score it:
 *   Chuck McElroy / Moises Alou #650  1682570154375x747588926035460100
 *     vertical text x 4–10
 * The strip is x 0–14.
 *
 * Action Series team stickers print a team name in the middle of the card,
 * not on these plates. A surname that is not inside a plate stays held.
 */
import type { MaskRegion } from "@shared/schema";

export const FLEER_1990_SET_ID = "7bb0e667-46ce-5cfe-a76c-a51044756725";
export const FLEER_1990_PROFILE_ID = "1990-fleer";

export const FLEER_1990_REGIONS: readonly MaskRegion[] = [
  { xPct: 0, yPct: 82, wPct: 100, hPct: 18, type: "blur", radiusPct: 0 },
  { xPct: 0, yPct: 0, wPct: 14, hPct: 100, type: "blur", radiusPct: 0 },
];
