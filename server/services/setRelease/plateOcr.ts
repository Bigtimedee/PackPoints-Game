/**
 * Second OCR pass for a measured name plate.
 * The shared grayscale normalize pass reads most 1988 Donruss names. On a
 * white-on-red bar it can return no words (Ron Gant #654: color OCR of the
 * band reads "Ron Gant"; grayscale normalize of that same crop does not).
 * This pass keeps the color and upscales the band before asking for word boxes.
 */
import sharp from "sharp";
import Tesseract from "tesseract.js";
import type { MaskRegion } from "@shared/schema";
import type { NameOcrBox } from "./nameRegion";

const PLATE_OCR_WIDTH = 1200;

export async function ocrNamePlate(bytes: Buffer, region: MaskRegion): Promise<NameOcrBox[]> {
  const meta = await sharp(bytes).metadata();
  const width = meta.width ?? 0;
  const height = meta.height ?? 0;
  if (!(width > 0) || !(height > 0)) return [];
  const left = clampInt(width * region.xPct / 100, 0, width - 1);
  const top = clampInt(height * region.yPct / 100, 0, height - 1);
  const plateWidth = clampInt(width * region.wPct / 100, 1, width - left);
  const plateHeight = clampInt(height * region.hPct / 100, 1, height - top);
  const extracted = await sharp(bytes).extract({ left, top, width: plateWidth, height: plateHeight }).toBuffer();
  const scaled = await sharp(extracted).resize({ width: Math.max(plateWidth, PLATE_OCR_WIDTH) }).toBuffer();
  const scaledMeta = await sharp(scaled).metadata();
  const scaleX = plateWidth / (scaledMeta.width || PLATE_OCR_WIDTH);
  const scaleY = plateHeight / (scaledMeta.height || plateHeight);
  const worker = await Tesseract.createWorker("eng", 1, { logger: () => {} });
  try {
    const result = await worker.recognize(scaled, {}, { text: true, blocks: true });
    const words: NameOcrBox[] = [];
    for (const block of result.data.blocks || []) {
      for (const paragraph of block.paragraphs || []) {
        for (const line of paragraph.lines || []) {
          for (const word of line.words || []) {
            const text = (word.text || "").trim();
            const bbox = word.bbox;
            if (!text || !bbox) continue;
            words.push({
              text,
              x: left + bbox.x0 * scaleX,
              y: top + bbox.y0 * scaleY,
              w: (bbox.x1 - bbox.x0) * scaleX,
              h: (bbox.y1 - bbox.y0) * scaleY,
            });
          }
        }
      }
    }
    return words;
  } finally {
    await worker.terminate();
  }
}

function clampInt(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(value)));
}
