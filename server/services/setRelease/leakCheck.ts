/**
 * Leak check on a masked card.
 * OCR of the masked image must not read the checklist name, surname, or signature.
 * The painted regions must also cover the name box measured on the source.
 */
import type { MaskRegion } from "@shared/schema";
import { regionsCoverNameBox, type NameBoxPct, type NameOcrBox } from "./nameRegion";
import { nameTokenHits, normalizeNameLetters } from "./text";

export type LeakReason = "name_visible" | "name_box_uncovered";

export function fuzzyTextHit(needle: string, token: string): boolean {
  return nameTokenHits(needle, token) || nameTokenHits(token, needle);
}

function wordLeaks(playerName: string, signature: string | null, word: string): boolean {
  if (nameTokenHits(playerName, word)) return true;
  if (signature && normalizeNameLetters(signature).length >= 4 && fuzzyTextHit(signature, word)) return true;
  return false;
}

export function judgeMaskedLeak(input: {
  words: NameOcrBox[];
  playerName: string;
  signature?: string | null;
  regions: MaskRegion[];
  nameBox: NameBoxPct | null;
}): { pass: true } | { pass: false; reason: LeakReason } {
  for (const word of input.words) {
    if (wordLeaks(input.playerName, input.signature ?? null, word.text)) {
      return { pass: false, reason: "name_visible" };
    }
  }
  if (!input.nameBox || !regionsCoverNameBox(input.regions, input.nameBox)) {
    return { pass: false, reason: "name_box_uncovered" };
  }
  return { pass: true };
}
