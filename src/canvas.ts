// Scene -> canvas (PNG export and thumbnails). Same draw order as the SVG and PDF output.

import type { Note } from "./parse";
import { drawRuns } from "./pdf";
import type { Scene, TextRun } from "./scene";

const css = (c: [number, number, number, number]) => `rgba(${c[0]},${c[1]},${c[2]},${c[3] / 255})`;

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

export function renderToCanvas(scene: Scene, bitmaps: Map<number, ImageBitmap>, scale: number): HTMLCanvasElement {
  const c = document.createElement("canvas");
  const s = Math.min(scale, 16000 / scene.height, 8000 / scene.width);
  c.width = Math.ceil(scene.width * s);
  c.height = Math.ceil(scene.height * s);
  const ctx = c.getContext("2d")!;
  ctx.scale(s, s);
  ctx.fillStyle = css(scene.background);
  ctx.fillRect(0, 0, scene.width, scene.height);
  drawRuns(ctx, scene.items.filter((i): i is TextRun => i.kind === "text"));
  for (const it of scene.items) {
    if (it.kind === "image") {
      const b = bitmaps.get(it.mediaId);
      if (b) ctx.drawImage(b, it.x, it.y, it.w, it.h);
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
