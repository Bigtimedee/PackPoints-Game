/** Automated source-image filters for the two-click set release. Pure. */

/**
 * Short-side floor for a new scan. 600 rejected live 1988 Topps scans.
 * The 1988 recrop keeps a printed card and only scales a result that is
 * narrower than 360 (`maskSourceOverrides.ts`), which is also the 1986
 * Topps source-aspect minimum width. That is the stored-scan floor.
 */
export const MIN_SHORT_SIDE = 360;
export const PLACEHOLDER_BYTE_LIMIT = 2500;

export type QualityReason =
  | "front_back_composite"
  | "back_only"
  | "wrong_brand"
  | "wrong_year"
  | "too_small"
  | "placeholder";

export interface SourceFacts {
  width: number;
  height: number;
  byteLength: number;
  imageUrl?: string | null;
  ocrText?: string | null;
  expectedBrand: string;
  expectedYear: number;
  supplierSet?: string | null;
  supplierYear?: number | null;
  supplierBrand?: string | null;
  /** An approved current mask already proves the scan is a real card. */
  skipSizeCheck?: boolean;
}

const PLACEHOLDER_URL = /placeholder|no[-_]?image|silhouette|generic[-_]?card|coming[-_]?soon|blank[-_]?card|unavailable/i;

const BRANDS = ["upper deck", "topps", "fleer", "donruss", "bowman", "score", "panini"] as const;

const BACK_MARKERS: RegExp[] = [
  /\bcareer\b/i,
  /\bavg\b/i,
  /\bhr\b/i,
  /\brbi\b/i,
  /\bera\b/i,
  /\bborn\b/i,
  /\bbats\b/i,
  /\bthrows\b/i,
  /printed in/i,
  /©/,
  /\bcomplete major\b/i,
];

function yearsIn(text: string): number[] {
  const found: number[] = [];
  for (const match of text.matchAll(/\b(?:19|20)\d{2}\b/g)) found.push(Number(match[0]));
  return found;
}

function brandsIn(text: string): string[] {
  const hay = text.toLowerCase();
  return BRANDS.filter((brand) => hay.includes(brand));
}

function expectedBrandKey(brand: string): string {
  const hay = brand.toLowerCase();
  return BRANDS.find((item) => hay.includes(item)) ?? hay.trim();
}

function backMarkerCount(text: string): number {
  return BACK_MARKERS.filter((pattern) => pattern.test(text)).length;
}

export function classifySource(input: SourceFacts): { ok: true } | { ok: false; reason: QualityReason } {
  const url = input.imageUrl ?? "";
  if (PLACEHOLDER_URL.test(url) || (input.byteLength > 0 && input.byteLength < PLACEHOLDER_BYTE_LIMIT)) {
    return { ok: false, reason: "placeholder" };
  }
  const width = input.width;
  const height = input.height;
  if (!(width > 0) || !(height > 0)) return { ok: false, reason: "too_small" };
  if (!input.skipSizeCheck && Math.min(width, height) < MIN_SHORT_SIDE) {
    return { ok: false, reason: "too_small" };
  }
  // Two portrait cards stacked (front over back) are much taller than one card.
  // A single card turned sideways is wide, not this tall, so the baker can still rotate it.
  if (height / width >= 2.1) return { ok: false, reason: "front_back_composite" };

  const text = `${input.supplierSet ?? ""} ${input.supplierBrand ?? ""} ${input.ocrText ?? ""}`;
  const expectedYear = input.expectedYear;
  const supplierYear = input.supplierYear;
  if (typeof supplierYear === "number" && supplierYear !== expectedYear) {
    return { ok: false, reason: "wrong_year" };
  }
  const years = yearsIn(text);
  if (years.length > 0 && !years.includes(expectedYear)) return { ok: false, reason: "wrong_year" };

  const expected = expectedBrandKey(input.expectedBrand);
  const supplierBrand = (input.supplierBrand ?? "").toLowerCase();
  if (supplierBrand && !supplierBrand.includes(expected)) return { ok: false, reason: "wrong_brand" };
  const brands = brandsIn(text);
  if (brands.length > 0 && !brands.some((brand) => brand === expected || expected.includes(brand))) {
    return { ok: false, reason: "wrong_brand" };
  }

  const markers = backMarkerCount(input.ocrText ?? "");
  if (markers >= 2) return { ok: false, reason: "back_only" };
  // A wide scan that also reads as a card back is a front-and-back composite, not a rotated front.
  if (width / height >= 1.15 && markers >= 1) return { ok: false, reason: "front_back_composite" };
  return { ok: true };
}
