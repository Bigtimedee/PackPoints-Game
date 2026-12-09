/**
 * 1990 Donruss name plates. Measured 2026-12-09 from CardHedge raw scans for
 * catalog set 64130c7a (the same host the release job downloads). The search
 * returned 743 cards. Base, All-Star, 5000K, Bonus, MVP, The Rookies, and
 * Grand Slammers print the surname in white script in the top header. Diamond
 * Kings and King of Kings print it in a gold plaque at the bottom.
 *
 * Header script, percent of that file. The lower black rule sits under the
 * script, and the photo starts at the next dark frame:
 *   Ken Griffey Jr. #365  1636050196376x163205900832079870  script y 6–14, rule 15.4
 *   Barry Bonds #126      1616258579809x920041002447667200  script y 6–15, frame 17.0
 *   Bo Jackson MVP BC-1   1666306240276x657229508003758100  script y 6–16, frame 16.8
 *   Nolan Ryan 5000K #659 1668544055453x810002525048300500  script y 6–15, frame 16.9
 *   Mark McGwire Grand Slammers #4  1765039938156x966976544828293100  script y 6–15, frame 17.0
 *   John Olerud The Rookies #2  1687995679160x164732078602846200  script y 11–18 on the small scan, ink through 14
 * The lowest measured script ink is 16. A top band must start within 3 points
 * of the top edge and stay at or under 35% tall. The band starts at 0 and
 * runs to 18, which is the header and not the photo.
 *
 * Bottom plaque:
 *   Bo Jackson Diamond Kings #1  1668544153770x568524227322267000  border y 85, letters y 88–89
 *   Nolan Ryan King of Kings #665  1668543831755x872130879811481300  border y 87, letters y 90–92
 *   Ken Griffey Jr. Diamond Kings #4  1668543948970x165844975517614100  plaque y 89–96, letters y 91–93
 * The highest plaque edge is 85. A full-width band that ends more than 3
 * points short of the bottom is mask_band_misplaced, so the band starts at
 * 85 and runs to the bottom edge. Height 15 stays under the 55% bottom limit.
 */
import type { MaskRegion } from "@shared/schema";

export const DONRUSS_1990_SET_ID = "64130c7a-6b1a-533c-9575-1089f7adfdce";
export const DONRUSS_1990_PROFILE_ID = "1990-donruss";

export const DONRUSS_1990_REGIONS: readonly MaskRegion[] = [
  { xPct: 0, yPct: 0, wPct: 100, hPct: 18, type: "blur", radiusPct: 0 },
  { xPct: 0, yPct: 85, wPct: 100, hPct: 15, type: "blur", radiusPct: 0 },
];
