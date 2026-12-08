/**
 * A card that already has the set's reviewed mask, a QA approval, and a
 * matching source does not need another OCR pass.
 */
import { existsSync, readFileSync, statSync } from "fs";
import path from "path";
import { CURRENT_MASK_VERSION } from "@shared/maskGeometry";
import { MASK_LAYOUT_SET_IDS } from "../../masking/maskProfiles";
import { TOPPS_1988_SET_ID, isTopps1988Plan } from "../../masking/topps1988Geometry";
import { topps1988ReviewedRowMatches } from "../../masking/topps1988Readiness";

const DONRUSS_SET_ID = MASK_LAYOUT_SET_IDS.donrussBaseball1987;

export function donrussExactBandPlan(plan: unknown): boolean {
  if (!plan || typeof plan !== "object") return false;
  const parsed = plan as { maskVersion?: string; layoutClass?: string; regions?: Array<{ xPct?: number; yPct?: number; wPct?: number; hPct?: number; type?: string }> };
  const band = parsed.regions?.[0];
  return parsed.maskVersion === CURRENT_MASK_VERSION
    && parsed.layoutClass === "BOTTOM_PLAQUE"
    && parsed.regions?.length === 1
    && band?.xPct === 0 && band?.yPct === 84 && band?.wPct === 100 && band?.hPct === 16 && band?.type === "blur";
}

export function assessExistingReadyMask(input: {
  setId: string;
  cardId: string;
  player: string;
  imageUrl: string;
  imageRotation: number;
  qaApproved: boolean;
  dir: string;
}): { ok: true; filename: string } | { ok: false } {
  if (!input.qaApproved) return { ok: false };
  if (input.setId !== TOPPS_1988_SET_ID && input.setId !== DONRUSS_SET_ID) return { ok: false };
  const stem = path.join(input.dir, `${input.cardId}_${CURRENT_MASK_VERSION}`);
  if (!existsSync(`${stem}.ok`) || existsSync(`${stem}.fail`)) return { ok: false };
  const filename = `${input.cardId}_${CURRENT_MASK_VERSION}.jpg`;
  const jpeg = path.join(input.dir, filename);
  try {
    if (!statSync(jpeg).isFile() || statSync(jpeg).size === 0) return { ok: false };
    const plan = JSON.parse(readFileSync(`${stem}.json`, "utf8"));
    if (input.setId === TOPPS_1988_SET_ID) {
      const sourceMatches = topps1988ReviewedRowMatches(input.cardId, {
        player: input.player,
        imageUrl: input.imageUrl,
        imageRotation: input.imageRotation,
      });
      if (!sourceMatches || !isTopps1988Plan(plan) || plan.maskVersion !== CURRENT_MASK_VERSION) return { ok: false };
      return { ok: true, filename };
    }
    if (!input.player.trim() || !input.imageUrl.startsWith("https://") || input.imageRotation !== 0) return { ok: false };
    if (!donrussExactBandPlan(plan)) return { ok: false };
    return { ok: true, filename };
  } catch {
    return { ok: false };
  }
}
