import { readFileSync } from "fs";
import path from "path";
import sharp from "sharp";
import { and, eq, sql } from "drizzle-orm";
import { cardReviewApprovals, gameSets, playableCards, type MaskRegion } from "@shared/schema";
import { CURRENT_MASK_VERSION } from "@shared/maskGeometry";
import { db } from "../../db";
import { cardSearch, normalizeImageUrl } from "../cardhedge/client";
import { MASKED_CARDS_DIR } from "../../masking/maskPlanStore";
import { bakeMaskedCardFromUrl, downloadMaskSource } from "../../masking/maskingService";
import { recognizeNameWords } from "../../masking/ocrRuntime";
import { readMaskFailureReason } from "../../masking/maskReadySidecar";
import { eligibleDealFilter } from "../playableSetEligibility";
import { volumeUseRatio } from "./disk";
import type { ReleaseChecklistCard, ReleaseDeps, ReleaseSetTarget } from "./job";
import type { NameOcrBox } from "./nameRegion";
import { assessExistingReadyMask } from "./readyMask";

const PAGE_SIZE = 100;
const MAX_PAGES = 26;

function yearOf(value: string | null | undefined): number | null {
  const match = (value ?? "").match(/\b(?:19|20)\d{2}\b/);
  return match ? Number(match[0]) : null;
}

export async function loadReleaseChecklist(set: ReleaseSetTarget): Promise<ReleaseChecklistCard[]> {
  const [row] = await db.select({
    query: gameSets.cardhedgeSetQuery,
    category: gameSets.cardhedgeCategory,
  }).from(gameSets).where(eq(gameSets.id, set.id)).limit(1);
  const stored = await db.select({
    id: playableCards.id,
    supplierId: playableCards.cardhedgeCardId,
    player: playableCards.player,
    number: playableCards.number,
    imageUrl: playableCards.imageUrl,
    setName: playableCards.set,
    imageRotation: playableCards.imageRotation,
  }).from(playableCards).where(eq(playableCards.gameSetId, set.id));
  const byKey = new Map<string, ReleaseChecklistCard>();
  for (const card of stored) {
    if (!card.supplierId || !card.player) continue;
    byKey.set(card.supplierId, {
      key: card.supplierId,
      supplierId: card.supplierId,
      player: card.player,
      number: card.number,
      imageUrl: card.imageUrl ?? "",
      signature: null,
      supplierSet: card.setName,
      supplierYear: yearOf(card.setName),
      supplierBrand: null,
      existingCardId: card.id,
      imageRotation: card.imageRotation ?? 0,
    });
  }
  if (row?.query) {
    try {
      for (let page = 1; page <= MAX_PAGES; page++) {
        const result = await cardSearch({
          set: row.query,
          category: row.category || undefined,
          page,
          page_size: PAGE_SIZE,
          raw_images_only: true,
        });
        const cards = result.cards ?? [];
        for (const card of cards) {
          if (!card.card_id || !card.player) continue;
          const prior = byKey.get(card.card_id);
          const image = normalizeImageUrl(card.image) ?? prior?.imageUrl ?? "";
          byKey.set(card.card_id, {
            key: card.card_id,
            supplierId: card.card_id,
            player: card.player,
            number: card.number ?? prior?.number ?? null,
            imageUrl: image,
            signature: null,
            supplierSet: card.set ?? prior?.supplierSet ?? null,
            supplierYear: yearOf(card.set) ?? prior?.supplierYear ?? null,
            supplierBrand: null,
            existingCardId: prior?.existingCardId ?? null,
          });
        }
        const pages = result.pages ?? page;
        if (cards.length === 0 || page >= pages) break;
      }
    } catch (error) {
      if (byKey.size === 0) throw error;
    }
  }
  return [...byKey.values()];
}

function boxesOf(words: Array<{ text?: string; x?: number; y?: number; w?: number; h?: number }>): NameOcrBox[] {
  return words.flatMap((word) => {
    if (!word.text || typeof word.x !== "number" || typeof word.y !== "number" || typeof word.w !== "number" || typeof word.h !== "number") return [];
    return [{ text: word.text, x: word.x, y: word.y, w: word.w, h: word.h }];
  });
}

export async function releaseDealableIds(setId: string): Promise<string[]> {
  const rows = await db.select({ id: playableCards.id }).from(playableCards).where(and(
    eq(playableCards.gameSetId, setId),
    eligibleDealFilter("playable_cards"),
    sql`LOWER(${playableCards.category}) = LOWER((SELECT sport FROM game_sets WHERE id = ${setId}))`,
  ));
  return rows.map((row) => row.id);
}

export function productionReleaseDeps(): ReleaseDeps {
  return {
    diskUseRatio: () => volumeUseRatio(MASKED_CARDS_DIR),
    loadChecklist: loadReleaseChecklist,
    fetchSource: (card) => downloadMaskSource(card.imageUrl, card.existingCardId ?? card.key),
    async inspectSource(bytes) {
      const meta = await sharp(bytes).metadata();
      const width = meta.width ?? 0;
      const height = meta.height ?? 0;
      try {
        const ocr = await recognizeNameWords(bytes, width || 800);
        if (ocr.timedOut) return { width, height, ocrText: "", boxes: [], ocrError: "ocr_unavailable" as const };
        const words = boxesOf(ocr.words);
        return { width, height, ocrText: words.map((word) => word.text).join(" "), boxes: words, ocrError: null };
      } catch {
        return { width, height, ocrText: "", boxes: [], ocrError: "ocr_error" as const };
      }
    },
    async bake(input) {
      const filename = await bakeMaskedCardFromUrl({
        ...input,
        allowUnprofiledExpansion: true,
        deferNameVisibility: true,
        persistRefusal: false,
      }, "warm");
      if (!filename || filename.includes("/") || filename.includes("..")) return null;
      const imagePath = path.join(MASKED_CARDS_DIR, filename);
      const planPath = path.join(MASKED_CARDS_DIR, `${input.cardId}_${CURRENT_MASK_VERSION}.json`);
      const plan = JSON.parse(readFileSync(planPath, "utf8")) as { regions?: MaskRegion[] };
      const masked = readFileSync(imagePath);
      const meta = await sharp(masked).metadata();
      let words: NameOcrBox[] = [];
      try {
        const ocr = await recognizeNameWords(masked, meta.width ?? 800);
        words = boxesOf(ocr.words);
      } catch {
        words = [];
      }
      return { filename, regions: plan.regions ?? [], words };
    },
    priorRefusal: (cardId) => readMaskFailureReason(cardId),
    async existingReadyMask(set, card) {
      if (!card.existingCardId) return null;
      const [approval] = await db.select({ cardId: cardReviewApprovals.cardId }).from(cardReviewApprovals).where(and(
        eq(cardReviewApprovals.cardId, card.existingCardId),
        eq(cardReviewApprovals.gameSetId, set.id),
        eq(cardReviewApprovals.source, "qa"),
      )).limit(1);
      const verdict = assessExistingReadyMask({
        setId: set.id,
        cardId: card.existingCardId,
        player: card.player,
        imageUrl: card.imageUrl,
        imageRotation: card.imageRotation ?? 0,
        qaApproved: Boolean(approval),
        dir: MASKED_CARDS_DIR,
      });
      return verdict.ok ? { filename: verdict.filename } : null;
    },
    eligibleCardIds: releaseDealableIds,
  };
}
