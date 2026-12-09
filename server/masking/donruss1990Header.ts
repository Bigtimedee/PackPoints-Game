/**
 * 1990 Donruss base header. The surname is white script on a red field.
 * Tesseract does not read that script, so a card is identified from the
 * pixels: the top 16% is mostly red and contains a limited amount of white
 * script. A Diamond Kings or King of Kings header is white and gold, not red.
 * The measured plate is still the only thing painted, and a surname that
 * remains readable after that paint is held.
 */
import sharp from "sharp";

const HEADER_PCT = 0.16;

export async function donruss1990HeaderScript(bytes: Buffer): Promise<boolean> {
  const counts = await headerInk(bytes);
  if (!counts) return false;
  const { red, white, n } = counts;
  if (n < 1000) return false;
  const redPct = red / n;
  const whitePct = white / n;
  return redPct >= 0.5 && whitePct >= 0.04 && whitePct <= 0.32;
}

/** White script still sitting in the header after the plate is painted. */
export async function donruss1990HeaderScriptRemains(bytes: Buffer): Promise<boolean> {
  const counts = await headerInk(bytes);
  if (!counts) return false;
  return counts.white / counts.n >= 0.015;
}

async function headerInk(bytes: Buffer): Promise<{ red: number; white: number; n: number } | null> {
  const meta = await sharp(bytes).metadata();
  const width = meta.width ?? 0;
  const height = meta.height ?? 0;
  if (width < 200 || height < 280) return null;
  const plateHeight = Math.max(1, Math.round(height * HEADER_PCT));
  const raw = await sharp(bytes)
    .extract({ left: 0, top: 0, width, height: plateHeight })
    .resize({ width: 240 })
    .raw()
    .toBuffer({ resolveWithObject: true });
  const { data, info } = raw;
  let red = 0;
  let white = 0;
  let n = 0;
  for (let i = 0; i < data.length; i += info.channels) {
    const r = data[i] ?? 0;
    const g = data[i + 1] ?? 0;
    const b = data[i + 2] ?? 0;
    n += 1;
    if (r > 150 && g < 110 && b < 100) red += 1;
    if (Math.min(r, g, b) > 165 && r > 185) white += 1;
  }
  return { red, white, n };
}
