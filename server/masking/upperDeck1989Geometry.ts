/**
 * 1989 Upper Deck name plate. Measured 2026-12-09 from CardHedge raw scans
 * for catalog set eb88c57e (the same host the release job downloads). The
 * search returned 147 cards, 132 with images. Base, Star Rookie, high
 * numbers, and the black-eagle logo card all print the surname in the white
 * footer under the photo. The team circle and the foil strip are not the name.
 *
 * Name ink, percent of that file:
 *   Ken Griffey Jr. #1 Star Rookie  1587446850514x224832321163624450  letters y 95.3–97.9
 *   John Smoltz #17                 1628548013608x998898959767306200  letters from y 93.5
 *   Randy Johnson #25               1610466145102x909602433527185400  letters y 95.2–97.9
 *   Don Mattingly #200              1680927443506x170241416470200320  letters y 95.0–97.6
 *   Dale Murphy #357                1670734552913x256015835083571200  letters y 95.0–98.3
 *   Jerome Walton #765              1763078517695x265951628245336060  letters from y 92.7, the highest
 *   Nolan Ryan #774                 1670205383800x910117657287065600  letters from y 93.9
 *   Jose Canseco #659 black eagle   1780117298116x594507107157934100  letters from y 94.2
 * The photo frame sits near y 90–91. A full-width bottom band has to reach
 * the bottom edge, so the band starts at 92 and runs to 100. Height 8 stays
 * under the 55% bottom limit.
 */
import type { MaskRegion } from "@shared/schema";

export const UPPER_DECK_1989_SET_ID = "eb88c57e-cbd5-5d4b-a223-37b8fa8f99c2";
export const UPPER_DECK_1989_PROFILE_ID = "1989-upper-deck-baseball";

export const UPPER_DECK_1989_REGIONS: readonly MaskRegion[] = [
  { xPct: 0, yPct: 92, wPct: 100, hPct: 8, type: "blur", radiusPct: 0 },
];
