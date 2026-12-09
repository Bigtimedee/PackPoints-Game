/**
 * 1991 Donruss name plate. Measured 2026-12-09 from CardHedge raw scans for
 * catalog set e4f4a86e (the same host the release job downloads). The search
 * returned 815 cards. Rated Rookies are not in that raw list. Base, Diamond
 * Kings, Elite, Highlights, MVP, bonus cards, Grand Slammers, and All-Star
 * print the surname on a bottom bar or plaque. "THE ELITE SERIES" and the
 * MVP wordmark are not the player name.
 *
 * Bottom name ink, percent of that file. The bar slants, so the left end
 * sits higher than the middle:
 *   Frank Thomas #477        1669762288046x551753159682082600  left edge y 80, letters through 91, bar to 93
 *   Ken Griffey Jr. #77      1611109156454x256239075407167500  bar from 85
 *   Mike Greenwell Grand Slammers #14  1701154494644x192272736351682560  bar from 83
 *   Bo Jackson Highlights BC-10  1690244459313x903506663612612600  bar from 84
 *   Ken Griffey Jr. MVP #392  1611109814237x311159441131044860  bar from 86
 *   Ken Griffey Jr. All-Star #49  1611109456171x440000206498693100  bar from 88
 *   Barry Bonds Diamond Kings #4  1689988947828x481245888385384450  plaque y 90–96
 *   Barry Bonds Elite #1     1669762740809x253017604442218780  marble name y 92–94, under the photo frame at 87
 * The highest bar edge is 80. A full-width band that ends more than 3 points
 * short of the bottom is mask_band_misplaced, so the band starts at 80 and
 * runs to the bottom edge. Height 20 stays under the 55% bottom limit.
 */
import type { MaskRegion } from "@shared/schema";

export const DONRUSS_1991_SET_ID = "e4f4a86e-3908-5e93-af8f-fd8462c25d97";
export const DONRUSS_1991_PROFILE_ID = "1991-donruss";

export const DONRUSS_1991_REGIONS: readonly MaskRegion[] = [
  { xPct: 0, yPct: 80, wPct: 100, hPct: 20, type: "blur", radiusPct: 0 },
];
