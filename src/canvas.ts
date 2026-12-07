// Scene -> canvas (PNG export, thumbnails, page pictures for Markdown and Word). Same draw
// order as the SVG and PDF output.

import type { Note } from "./parse";
import { drawRuns } from "./pdf";
import { placePdf, type Scene, type TextRun } from "./scene";

const css = (c: [number, number, number, number]) => `rgba(${c[0]},${c[1]},${c[2]},${c[3] / 255})`;

/** A rendered page of an imported PDF, keyed `${mediaId}:${pageIndex}`. */
export type PdfBitmaps = Map<string, { canvas: CanvasImageSource; w: number; h: number }>;

export async function decodeMedia(note: Note): Promise<Map<number, ImageBitmap>> {
  const out = new Map<number, ImageBitmap>();
  for (const [id, m] of note.media) {
    if (/\.(spi|pdf|dat)$/i.test(m.name)) continue;
    try {
      out.set(id, await createImageBitmap(new Blob([m.bytes as BlobPart])));
    } catch {
      // Not an image the browser can decode; it is skipped on the page.
    }
  }
  return out;
}

/** Renders the imported-PDF pages the scenes use (pdf.js, loaded on demand). */
export async function decodePdfPages(note: Note, scenes: Scene[], widthPx: number): Promise<PdfBitmaps> {
  const out: PdfBitmaps = new Map();
  const wanted = scenes.flatMap((s) => s.items.flatMap((i) => (i.kind === "pdf" ? [i] : [])));
  if (!wanted.length) return out;
  const { openPdf, renderPdfPage, closePdf } = await import("./pdfjs");
  const docs = new Map<number, Awaited<ReturnType<typeof openPdf>> | null>();
  for (const it of wanted) {
    const key = `${it.mediaId}:${it.pageIndex}`;
    if (out.has(key)) continue;
    if (!docs.has(it.mediaId)) {
      const m = note.media.get(it.mediaId);
      docs.set(it.mediaId, m ? await openPdf(m.bytes).catch(() => null) : null);
    }
    const doc = docs.get(it.mediaId);
    if (!doc) continue;
    try {
      const r = await renderPdfPage(doc, it.pageIndex, widthPx);
      out.set(key, r);
    } catch {
      // Left blank, as on screen.
    }
  }
  for (const d of docs.values()) closePdf(d);
  return out;
}

export function renderToCanvas(scene: Scene, bitmaps: Map<number, ImageBitmap>, scale: number, pdfPages: PdfBitmaps = new Map()): HTMLCanvasElement {
  const c = document.createElement("canvas");
  const s = Math.min(scale, 16000 / scene.height, 8000 / scene.width);
  c.width = Math.ceil(scene.width * s);
  c.height = Math.ceil(scene.height * s);
  const ctx = c.getContext("2d")!;
  ctx.scale(s, s);
  ctx.fillStyle = css(scene.background);
  ctx.fillRect(0, 0, scene.width, scene.height);
  for (const it of scene.items) {
    if (it.kind !== "pdf") continue;
    const got = pdfPages.get(`${it.mediaId}:${it.pageIndex}`);
    if (!got) continue;
    const p = placePdf(it, got.w, got.h);
    ctx.drawImage(got.canvas, p.x, p.y, p.w, p.h);
  }
  drawRuns(ctx, scene.items.filter((i): i is TextRun => i.kind === "text"));
  for (const it of scene.items) {
    if (it.kind === "image") {
      const b = bitmaps.get(it.mediaId);
      if (!b) continue;
      ctx.save();
      if (it.angle) {
        ctx.translate(it.x + it.w / 2, it.y + it.h / 2);
        ctx.rotate((it.angle * Math.PI) / 180);
        ctx.translate(-(it.x + it.w / 2), -(it.y + it.h / 2));
      }
      const k = it.crop;
      if (k) ctx.drawImage(b, k.x0, k.y0, k.x1 - k.x0, k.y1 - k.y0, it.x, it.y, it.w, it.h);
      else ctx.drawImage(b, it.x, it.y, it.w, it.h);
      ctx.restore();
    } else if (it.kind === "shape") {
      const p = new Path2D(it.d);
      if (it.fill) {
        ctx.fillStyle = css(it.fill);
        ctx.fill(p);
      }
      if (it.stroke) {
        ctx.strokeStyle = css(it.stroke);
        ctx.lineWidth = it.width;
        ctx.lineJoin = "round";
        ctx.lineCap = "round";
        ctx.stroke(p);
      }
    } else if (it.kind === "ink") {
      ctx.globalCompositeOperation = it.highlighter ? "multiply" : "source-over";
      ctx.fillStyle = css(it.color);
      ctx.fill(new Path2D(it.d));
      ctx.globalCompositeOperation = "source-over";
    }
  }
  return c;
}
