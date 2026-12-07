// Scene -> PDF, in the browser. Handwriting, shapes and highlighter stay vector (crisp at
// any zoom); photos are embedded as-is; typed text is drawn onto a high-resolution
// transparent layer so every script and font renders exactly as on screen.

import { BlendMode, PDFDocument, rgb as pdfRgb, type PDFImage, type PDFPage } from "pdf-lib";
import type { Note } from "./parse";
import { fontCss, type Scene, type TextRun } from "./scene";

/** Long edge in points of an A4 page; Samsung pages are scaled so the width matches A4. */
const A4_WIDTH_PT = 595.28;
/** Pixels per PDF point for the text layer (3 ≈ 216 dpi). */
const TEXT_RES = 3;

const col = (c: [number, number, number, number]) => pdfRgb(c[0] / 255, c[1] / 255, c[2] / 255);

export async function scenesToPdf(note: Note, scenes: Scene[], title: string): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(title);
  pdf.setProducer("Inkward (browser-local Samsung Notes converter)");
  pdf.setCreator("Inkward");
  const images = new Map<number, PDFImage | null>();

  for (const scene of scenes) {
    const k = A4_WIDTH_PT / scene.width;
    const W = scene.width * k;
    const H = scene.height * k;
    const page = pdf.addPage([W, H]);
    page.drawRectangle({ x: 0, y: 0, width: W, height: H, color: col(scene.background) });

    const runs = scene.items.filter((i): i is TextRun => i.kind === "text");
    if (runs.length) {
      const layer = await textLayerPng(runs, scene.width, scene.height, k * TEXT_RES);
      const img = await pdf.embedPng(layer);
      page.drawImage(img, { x: 0, y: 0, width: W, height: H });
    }

    for (const it of scene.items) {
      if (it.kind === "image") {
        let img = images.get(it.mediaId);
        if (img === undefined) {
          img = await embedMedia(pdf, note, it.mediaId);
          images.set(it.mediaId, img);
        }
        if (img) page.drawImage(img, { x: it.x * k, y: H - (it.y + it.h) * k, width: it.w * k, height: it.h * k });
      } else if (it.kind === "shape") {
        drawPath(page, it.d, k, H, {
          fill: it.fill,
          stroke: it.stroke,
          width: it.width,
        });
      } else if (it.kind === "ink") {
        drawPath(page, it.d, k, H, { fill: it.color, stroke: null, width: 0, multiply: it.highlighter });
      }
    }
  }
  return pdf.save();
}

function drawPath(
  page: PDFPage,
  d: string,
  k: number,
  H: number,
  o: { fill: [number, number, number, number] | null; stroke: [number, number, number, number] | null; width: number; multiply?: boolean },
) {
  page.drawSvgPath(d, {
    x: 0,
    y: H,
    scale: k,
    color: o.fill ? col(o.fill) : undefined,
    opacity: o.fill ? o.fill[3] / 255 : undefined,
    borderColor: o.stroke ? col(o.stroke) : undefined,
    borderOpacity: o.stroke ? o.stroke[3] / 255 : undefined,
    borderWidth: o.stroke ? o.width * k : undefined,
    blendMode: o.multiply ? BlendMode.Multiply : undefined,
  });
}

async function embedMedia(pdf: PDFDocument, note: Note, id: number): Promise<PDFImage | null> {
  const m = note.media.get(id);
  if (!m) return null;
  const b = m.bytes;
  try {
    if (b[0] === 0x89 && b[1] === 0x50) return await pdf.embedPng(b);
    if (b[0] === 0xff && b[1] === 0xd8) return await pdf.embedJpg(b);
    // WebP, GIF, BMP, HEIC (where the browser can decode it): re-encode through a canvas.
    const bmp = await createImageBitmap(new Blob([b as BlobPart]));
    const c = new OffscreenCanvas(bmp.width, bmp.height);
    c.getContext("2d")!.drawImage(bmp, 0, 0);
    const png = await c.convertToBlob({ type: "image/png" });
    return await pdf.embedPng(new Uint8Array(await png.arrayBuffer()));
  } catch {
    return null;
  }
}

async function textLayerPng(runs: TextRun[], w: number, h: number, s: number): Promise<Uint8Array> {
  // Cap the bitmap so very long pageless notes stay within canvas limits.
  const scale = Math.min(s, 16000 / h, 8000 / w);
  const c = document.createElement("canvas");
  c.width = Math.ceil(w * scale);
  c.height = Math.ceil(h * scale);
  const ctx = c.getContext("2d")!;
  ctx.scale(scale, scale);
  drawRuns(ctx, runs);
  const blob = await new Promise<Blob>((res) => c.toBlob((b) => res(b!), "image/png"));
  return new Uint8Array(await blob.arrayBuffer());
}

export function drawRuns(ctx: CanvasRenderingContext2D, runs: TextRun[]) {
  ctx.textBaseline = "alphabetic";
  for (const r of runs) {
    ctx.save();
    if (r.rotate) {
      const [a, cx, cy] = r.rotate;
      ctx.translate(cx, cy);
      ctx.rotate((a * Math.PI) / 180);
      ctx.translate(-cx, -cy);
    }
    if (r.background) {
      ctx.fillStyle = `rgba(${r.background[0]},${r.background[1]},${r.background[2]},${r.background[3] / 255})`;
      ctx.fillRect(r.x, r.y - r.size * 0.95, r.width, r.size * 1.25);
    }
    ctx.font = fontCss(r.size, r.bold, r.italic);
    ctx.fillStyle = `rgba(${r.color[0]},${r.color[1]},${r.color[2]},${r.color[3] / 255})`;
    ctx.fillText(r.text, r.x, r.y);
    const lw = Math.max(1, r.size / 14);
    if (r.underline) ctx.fillRect(r.x, r.y + r.size * 0.12, r.width, lw);
    if (r.strike) ctx.fillRect(r.x, r.y - r.size * 0.3, r.width, lw);
    ctx.restore();
  }
}
