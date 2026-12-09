/**
 * 1990 Upper Deck name plate. Measured 2026-12-09 from CardHedge raw scans
 * for catalog set 72dc22b4 (the same host the release job downloads). The
 * search returned 825 cards, 499 with images. Base, Star Rookie, the high
 * numbers, and the 300th-win card print the surname in the white footer
 * under the photo. The team wordmark, the Star Rookie logo, and the win
 * ribbon are not the player name.
 *
 * Name ink, percent of that file:
 *   Greg Vaughn #25            1669169124740x627835984342965500  letters y 93.0–96.5
 *   Ben McDonald #54 Star Rookie  1669169134417x393868457792996740  letters y 93.9–96.7
 *   Ben McDonald #54 Orioles   1669169150808x126249798615619020  letters from y 91.9, the highest
 *   Ken Griffey Jr. #156       1653924029377x888409759919699000  letters y 95.0–97.9
 *   Sid Bream #250             1669172267108x936947414545306100  letters y 93.6–96.0
 *   Charlie O'Brien #650       1669172079688x283243691459543100  letters y 94.3–97.0
 *   Nolan Ryan #734            1669179368371x553120734171741400  letters y 95.5–98.3
 * The photo frame ends just above that footer. The highest letters start
 * at 91.9. A full-width bottom band has to reach the bottom edge, and the
 * opaque-fill sample needs a margin above those letters, so the band starts
 * at 89 and runs to 100. Height 11 stays under the 12% full-band check and
 * the 55% bottom limit.
 */
import type { MaskRegion } from "@shared/schema";

export const UPPER_DECK_1990_SET_ID = "72dc22b4-38e0-5f7a-8295-a7f5488a5e81";
export const UPPER_DECK_1990_PROFILE_ID = "1990-upper-deck-baseball";

export const UPPER_DECK_1990_REGIONS: readonly MaskRegion[] = [
  { xPct: 0, yPct: 89, wPct: 100, hPct: 11, type: "blur", radiusPct: 0 },
];
