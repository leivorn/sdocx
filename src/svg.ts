// Scene -> standalone SVG markup. Used by the on-screen viewer and the SVG export.

import { FONT_FAMILY, placePdf, type PdfItem, type Scene } from "./scene";
import type { RGBA } from "./parse";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
export const rgb = (c: RGBA) => `rgb(${c[0]},${c[1]},${c[2]})`;
const r2 = (v: number) => Math.round(v * 100) / 100;

export interface SvgOptions {
  /** Pixel size of a picture, needed to show a cropped part of it. */
  mediaSize?: (id: number) => { w: number; h: number } | null;
  /** A rendered imported-PDF page (bitmap URL and the source page size), or null while it
   *  is still being drawn: a placeholder is shown in its place. */
  pdf?: (it: PdfItem) => { url: string; w: number; h: number } | null;
}

export function sceneToSvg(scene: Scene, mediaUrl: (id: number) => string | null, o: SvgOptions = {}): string {
  const out: string[] = [];
  out.push(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${scene.width} ${scene.height}" width="${scene.width}" height="${scene.height}" font-family="${esc(FONT_FAMILY)}">`,
    `<rect width="100%" height="100%" fill="${rgb(scene.background)}"/>`,
  );
  for (const it of scene.items) {
    if (it.kind === "pdf") {
      const got = o.pdf?.(it) ?? null;
      const p = placePdf(it, got?.w ?? 0, got?.h ?? 0);
      if (got) out.push(`<image class="sdocx-pdf" href="${esc(got.url)}" x="${r2(p.x)}" y="${r2(p.y)}" width="${r2(p.w)}" height="${r2(p.h)}" preserveAspectRatio="none"/>`);
      else out.push(`<rect class="sdocx-pdf-wait" x="${r2(p.x)}" y="${r2(p.y)}" width="${r2(p.w)}" height="${r2(it.fit ? Math.min(p.h, p.w * 1.414) : p.h)}" fill="#f1f0f6"/>`);
    } else if (it.kind === "image") {
      const url = mediaUrl(it.mediaId);
      if (!url) continue;
      const tf = it.angle ? ` transform="rotate(${r2(it.angle)} ${r2(it.x + it.w / 2)} ${r2(it.y + it.h / 2)})"` : "";
      const size = it.crop ? o.mediaSize?.(it.mediaId) : null;
      if (it.crop && size) {
        // Show only the cropped part: a nested viewport whose viewBox is the crop box.
        const c = it.crop;
        out.push(
          `<g${tf}><svg x="${r2(it.x)}" y="${r2(it.y)}" width="${r2(it.w)}" height="${r2(it.h)}" viewBox="${c.x0} ${c.y0} ${c.x1 - c.x0} ${c.y1 - c.y0}" preserveAspectRatio="none"><image href="${esc(url)}" width="${size.w}" height="${size.h}" preserveAspectRatio="none"/></svg></g>`,
        );
      } else out.push(`<image${tf} href="${esc(url)}" x="${r2(it.x)}" y="${r2(it.y)}" width="${r2(it.w)}" height="${r2(it.h)}" preserveAspectRatio="none"/>`);
    } else if (it.kind === "shape") {
      const fill = it.fill ? `fill="${rgb(it.fill)}" fill-opacity="${r2(it.fill[3] / 255)}"` : `fill="none"`;
      const stroke = it.stroke ? ` stroke="${rgb(it.stroke)}" stroke-opacity="${r2(it.stroke[3] / 255)}" stroke-width="${r2(it.width)}" stroke-linejoin="round" stroke-linecap="round"` : "";
      out.push(`<path d="${it.d}" ${fill}${stroke}/>`);
    } else if (it.kind === "ink") {
      const a = it.color[3] / 255;
      out.push(
        `<path d="${it.d}" fill="${rgb(it.color)}"${a < 1 ? ` fill-opacity="${r2(a)}"` : ""}${it.highlighter ? ` style="mix-blend-mode:multiply"` : ""}/>`,
      );
    } else {
      if (it.background) {
        out.push(`<rect${it.rotate ? ` transform="rotate(${r2(it.rotate[0])} ${r2(it.rotate[1])} ${r2(it.rotate[2])})"` : ""} x="${r2(it.x)}" y="${r2(it.y - it.size * 0.95)}" width="${r2(it.width)}" height="${r2(it.size * 1.25)}" fill="${rgb(it.background)}" fill-opacity="${r2(it.background[3] / 255)}"/>`);
      }
      const deco = [it.underline && "underline", it.strike && "line-through"].filter(Boolean).join(" ");
      const tf = it.rotate ? ` transform="rotate(${r2(it.rotate[0])} ${r2(it.rotate[1])} ${r2(it.rotate[2])})"` : "";
      out.push(
        `<text${tf} x="${r2(it.x)}" y="${r2(it.y)}" font-size="${r2(it.size)}" fill="${rgb(it.color)}"${it.bold ? ` font-weight="700"` : ""}${it.italic ? ` font-style="italic"` : ""}${deco ? ` text-decoration="${deco}"` : ""} xml:space="preserve">${esc(it.text)}</text>`,
      );
    }
  }
  out.push("</svg>");
  return out.join("");
}
