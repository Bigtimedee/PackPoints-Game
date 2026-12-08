/**
 * Name-plate region from OCR boxes plus the set layout prior.
 * The mask is the detected name, snapped to the edge that name sits on.
 * It is never a fixed bottom-only slab.
 */
import type { MaskRegion } from "@shared/schema";
import { anyRegionCoversPoint } from "@shared/maskGeometry";
import { nameTokenHits } from "./text";

export interface NameOcrBox {
  text: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface NameBoxPct {
  xPct: number;
  yPct: number;
  wPct: number;
  hPct: number;
}

export type ReleaseAnchor = "top" | "bottom" | "both";

export function releaseAnchor(profileAnchor: ReleaseAnchor, year: number, brand: string): ReleaseAnchor {
  if (profileAnchor === "top" || profileAnchor === "both") return profileAnchor;
  if (year === 1989 && brand.toLowerCase().includes("fleer")) return "top";
  return profileAnchor;
}

function tokenHit(playerName: string, text: string): boolean {
  return nameTokenHits(playerName, text);
}

function toPct(box: NameOcrBox, width: number, height: number): NameBoxPct {
  return {
    xPct: (box.x / width) * 100,
    yPct: (box.y / height) * 100,
    wPct: (box.w / width) * 100,
    hPct: (box.h / height) * 100,
  };
}

function union(boxes: NameBoxPct[]): NameBoxPct {
  const x0 = Math.min(...boxes.map((box) => box.xPct));
  const y0 = Math.min(...boxes.map((box) => box.yPct));
  const x1 = Math.max(...boxes.map((box) => box.xPct + box.wPct));
  const y1 = Math.max(...boxes.map((box) => box.yPct + box.hPct));
  return { xPct: x0, yPct: y0, wPct: x1 - x0, hPct: y1 - y0 };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Full-width bottom slab that does not follow a detected name. */
export function isFixedBottomSlab(region: MaskRegion): boolean {
  return region.xPct <= 1 && region.wPct >= 99 && region.yPct >= 50 && region.hPct >= 40;
}

export function regionsCoverNameBox(regions: MaskRegion[], box: NameBoxPct): boolean {
  if (regions.length === 0) return false;
  const points: Array<[number, number]> = [
    [box.xPct + box.wPct / 2, box.yPct + box.hPct / 2],
    [box.xPct, box.yPct],
    [box.xPct + box.wPct, box.yPct],
    [box.xPct, box.yPct + box.hPct],
    [box.xPct + box.wPct, box.yPct + box.hPct],
  ];
  return points.every(([x, y]) => anyRegionCoversPoint(regions, x, y));
}

function plateRegion(box: NameBoxPct, edge: "top" | "bottom"): MaskRegion {
  if (edge === "top") {
    const bottom = clamp(box.yPct + box.hPct + 2, box.hPct + 2, 35);
    return { xPct: 0, yPct: 0, wPct: 100, hPct: bottom, type: "blur" };
  }
  const top = clamp(box.yPct - 2, 45, 98);
  const height = clamp(100 - top, box.hPct + 2, 55);
  return { xPct: 0, yPct: 100 - height, wPct: 100, hPct: height, type: "blur" };
}

function tightRegion(box: NameBoxPct): MaskRegion {
  const x = clamp(box.xPct - 2, 0, 98);
  const y = clamp(box.yPct - 2, 0, 98);
  const w = clamp(box.wPct + 4, 4, 100 - x);
  const h = clamp(box.hPct + 4, 3, Math.min(20, 100 - y));
  return { xPct: x, yPct: y, wPct: w, hPct: h, type: "blur" };
}

export function detectNameMask(input: {
  boxes: NameOcrBox[];
  imageWidth: number;
  imageHeight: number;
  playerName: string;
  profileAnchor: ReleaseAnchor;
  year: number;
  brand: string;
}): { ok: true; regions: MaskRegion[]; nameBox: NameBoxPct } | { ok: false; reason: "name_not_detected" } {
  const width = input.imageWidth;
  const height = input.imageHeight;
  if (!(width > 0) || !(height > 0)) return { ok: false, reason: "name_not_detected" };
  const hits = input.boxes
    .filter((box) => box.w > 0 && box.h > 0 && tokenHit(input.playerName, box.text))
    .map((box) => toPct(box, width, height));
  if (hits.length === 0) return { ok: false, reason: "name_not_detected" };
  const anchor = releaseAnchor(input.profileAnchor, input.year, input.brand);
  const top = hits.filter((box) => box.yPct + box.hPct / 2 < 45);
  const bottom = hits.filter((box) => box.yPct + box.hPct / 2 > 55);
  let chosen = hits;
  let edge: "top" | "bottom" | "middle" = "middle";
  if (anchor === "top" && top.length > 0) { chosen = top; edge = "top"; }
  else if (anchor === "bottom" && bottom.length > 0) { chosen = bottom; edge = "bottom"; }
  else if (anchor === "both" && (top.length > 0 || bottom.length > 0)) {
    const regions: MaskRegion[] = [];
    if (top.length > 0) regions.push(plateRegion(union(top), "top"));
    if (bottom.length > 0) regions.push(plateRegion(union(bottom), "bottom"));
    const nameBox = union(chosen);
    return { ok: true, regions, nameBox };
  } else if (top.length > 0 && bottom.length === 0) { chosen = top; edge = "top"; }
  else if (bottom.length > 0 && top.length === 0) { chosen = bottom; edge = "bottom"; }
  const nameBox = union(chosen);
  const region = edge === "top" ? plateRegion(nameBox, "top") : edge === "bottom" ? plateRegion(nameBox, "bottom") : tightRegion(nameBox);
  if (isFixedBottomSlab(region) && nameBox.yPct + nameBox.hPct / 2 < 40) {
    return { ok: false, reason: "name_not_detected" };
  }
  return { ok: true, regions: [region], nameBox };
}
