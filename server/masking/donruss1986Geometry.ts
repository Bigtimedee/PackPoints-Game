/**
 * 1986 Donruss name plates. Measured 2026-12-09 from CardHedge raw scans for
 * catalog set c54ed617 (the same host the release job downloads). The search
 * returned 146 raw images: base, Diamond Kings, the puzzle, King of Kings,
 * and the Pete Rose Ty-Breaking card.
 *
 * Two fronts. Base, Diamond Kings, King of Kings, and Ty-Breaking print the
 * surname in a bottom bar or plaque. The Hank Aaron puzzle prints it in huge
 * letters across the top.
 *
 * Bottom surname ink, percent of that file. The position word on the base bar
 * is not the surname. The bar slants, so the left edge sits higher than the
 * letters:
 *   Kal Daniels #27       1631843193290x616637678616606600  705x1200  bar from 82, letters y 86–92
 *   Steve Sax #540        1631843319766x324248796098862700  705x1200  letters y 86–92
 *   Billy Beane #647      1631843310898x307774244586586940  791x1099  letters y 86–92
 *   Bret Saberhagen #100  1631843307815x174973851332338460  494x693   letters y 84–90
 *   Kirk Gibson DK #1     1631843187118x488312446533191000  740x1022  plaque y 88–96, letters y 90–94
 *   Pete Rose King of Kings #653  1631843243229x735464152415312900  letters y 90–94
 *   Pete Rose Ty-Breaking #644    1631843284835x365135473877906400  letters y 86–94
 * The highest bar edge is 82. A full-width band that ends more than 3 points
 * short of the bottom is mask_band_misplaced, so the band starts at 82 and
 * runs to the bottom edge. Height 18 stays under the 55% bottom limit.
 *
 * Top surname ink on the puzzle:
 *   Hank Aaron #602  1631843211452x583683994023959800  816x1128  letters y 4–32
 * A top band must start within 3 points of the top edge and stay at or under
 * 35% tall. The band starts at 0 and runs to 34.
 */
import type { MaskRegion } from "@shared/schema";

export const DONRUSS_1986_SET_ID = "c54ed617-573d-5d95-9355-2feea73a7435";
export const DONRUSS_1986_PROFILE_ID = "1986-donruss";

export const DONRUSS_1986_REGIONS: readonly MaskRegion[] = [
  { xPct: 0, yPct: 0, wPct: 100, hPct: 34, type: "blur", radiusPct: 0 },
  { xPct: 0, yPct: 82, wPct: 100, hPct: 18, type: "blur", radiusPct: 0 },
];
