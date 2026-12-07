// Turns a parsed page into a flat, renderer-neutral scene: positioned text runs, images and
// ink outlines in page units. The SVG viewer and the PDF exporter both draw from this, so
// what you see on screen is what lands in the PDF.

import { getStroke } from "perfect-freehand";
import type { ImageObject, Note, Page, Paragraph, Rect, RGBA, RichText, Span, Stroke } from "./parse";

// Samsung Notes sets typed text in Roboto; matching it keeps line breaks where the app put
// them. The page injects its self-hosted Roboto via setNoteFont().
const FALLBACK = `Roboto, "Segoe UI", "Helvetica Neue", Arial, "PingFang SC", "Hiragino Sans", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif`;
export let FONT_FAMILY = FALLBACK;
export function setNoteFont(family: string) {
  FONT_FAMILY = family ? `${family}, ${FALLBACK}` : FALLBACK;
}

export interface TextRun {
  kind: "text";
  x: number;
  /** Baseline. */
  y: number;
  text: string;
  size: number;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  color: RGBA;
  background: RGBA | null;
  width: number;
  /** Rotation (degrees) about a centre, for rotated text boxes. */
  rotate?: [number, number, number];
}

export interface ImageItem {
  kind: "image";
  x: number;
  y: number;
  w: number;
  h: number;
  mediaId: number;
  /** Part of the bitmap shown (source pixels); null = all of it. */
  crop: Rect | null;
  /** Rotation (degrees) about the picture's centre. */
  angle: number;
}

/** A page of an imported PDF, drawn first so ink and text sit on top of it. */
export interface PdfItem {
  kind: "pdf";
  x: number;
  y: number;
  w: number;
  h: number;
  mediaId: number;
  pageIndex: number;
  /** No box in the file: fit the PDF page to the width (keeping its shape) at the top. */
  fit: boolean;
}

export interface InkItem {
  kind: "ink";
  /** SVG path data of the filled outline. */
  d: string;
  color: RGBA;
  highlighter: boolean;
}

export interface ShapeItem {
  kind: "shape";
  d: string;
  stroke: RGBA | null;
  width: number;
  fill: RGBA | null;
}

export type SceneItem = PdfItem | TextRun | ImageItem | InkItem | ShapeItem;

export interface Scene {
  width: number;
  height: number;
  background: RGBA;
  items: SceneItem[];
}

export type Measure = (text: string, font: string) => number;

export function fontCss(size: number, bold: boolean, italic: boolean) {
  return `${italic ? "italic " : ""}${bold ? "700 " : "400 "}${size}px ${FONT_FAMILY}`;
}

/** Samsung lays typed text out on a 360-unit-wide virtual screen and scales it to the page. */
export function textScale(page: Page) {
  return page.width / 360;
}

export function buildScenes(note: Note, measure: Measure): Scene[] {
  // Body text is split into per-page sections; section i belongs to page i.
  const sections = note.body?.sections ?? [];
  return note.pages.map((page, i) => {
    const items: SceneItem[] = [];
    for (const b of page.pdfs) {
      const r = b.rect;
      items.push(
        r
          ? { kind: "pdf", x: r.x0, y: r.y0, w: r.x1 - r.x0, h: r.y1 - r.y0, mediaId: b.mediaId, pageIndex: b.pageIndex, fit: false }
          : { kind: "pdf", x: 0, y: 0, w: page.width, h: page.height, mediaId: b.mediaId, pageIndex: b.pageIndex, fit: true },
      );
    }
    const scale = textScale(page);
    const body = note.body;
    // Pictures on the page push body text below them (Samsung's default "top and bottom"
    // wrapping); body text never flows underneath a photo.
    const obstacles = page.objects
      .filter((o): o is ImageObject => o.kind === "image")
      .map((o) => [o.rect.y0, o.rect.y1] as [number, number]);
    const full = { x: 0, y: 0, w: page.width, h: page.height };
    if (body && sections[i] && sections[i][1] > 0) {
      const [start, len] = sections[i];
      layoutText(body, start, start + len, full, scale, measure, items, obstacles);
    } else if (body && i === 0 && sections.length === 0) {
      layoutText(body, 0, body.text.length, full, scale, measure, items, obstacles);
    }
    for (const o of page.objects) {
      if (o.kind === "text") {
        const r = o.rect;
        const from = items.length;
        layoutText(o.text, 0, o.text.text.length, { x: r.x0, y: r.y0, w: r.x1 - r.x0, h: r.y1 - r.y0 }, scale, measure, items);
        if (o.angle) {
          const rot: [number, number, number] = [o.angle, (r.x0 + r.x1) / 2, (r.y0 + r.y1) / 2];
          for (let k = from; k < items.length; k++) {
            const it = items[k];
            if (it.kind === "text") it.rotate = rot;
          }
        }
      } else if (o.kind === "image") {
        items.push(imageItem(o));
      } else if (o.kind === "shape") {
        items.push({ kind: "shape", d: o.d, stroke: o.stroke, width: o.width, fill: o.fill });
      } else {
        const ink = inkItem(o);
        if (ink) items.push(ink);
      }
    }
    return {
      width: page.width,
      height: page.height,
      background: page.background && page.background[3] > 0 ? page.background : [255, 255, 255, 255],
      items,
    };
  });
}

function imageItem(o: ImageObject): ImageItem {
  const r = o.rect;
  return { kind: "image", x: r.x0, y: r.y0, w: r.x1 - r.x0, h: r.y1 - r.y0, mediaId: o.mediaId, crop: o.crop ?? null, angle: o.angle || 0 };
}

// ---------------------------------------------------------------- ink

const HIGHLIGHTERS = /Marker|Highlighter/;

export function inkItem(s: Stroke): InkItem | null {
  const n = s.pressures.length;
  if (!n) return null;
  const highlighter = HIGHLIGHTERS.test(s.pen);
  const constant = highlighter || s.fixedWidth;
  const pts: [number, number, number][] = [];
  for (let i = 0; i < n; i++) {
    const p = constant ? 0.5 : Math.min(0.7, Math.max(0.4, s.pressures[i] || 0.5));
    pts.push([s.points[2 * i], s.points[2 * i + 1], p]);
  }
  // With thinning = 1 the outline width is size * pressure, matching Samsung's look of
  // a pen whose width varies between 40% and 70% of its nominal size.
  const outline = getStroke(pts, {
    size: constant ? s.size * 2 : s.size,
    thinning: constant ? 0 : 1,
    smoothing: 0.5,
    streamline: 0.2,
    simulatePressure: false,
    last: true,
    start: { cap: true },
    end: { cap: true },
  });
  if (outline.length < 2) return null;
  return { kind: "ink", d: outlineToPath(outline), color: s.color, highlighter };
}

function outlineToPath(pts: number[][]) {
  const f = (v: number) => Math.round(v * 100) / 100;
  let d = `M${f(pts[0][0])} ${f(pts[0][1])}Q`;
  for (let i = 0; i < pts.length; i++) {
    const [x0, y0] = pts[i];
    const [x1, y1] = pts[(i + 1) % pts.length];
    d += `${f(x0)} ${f(y0)} ${f((x0 + x1) / 2)} ${f((y0 + y1) / 2)} `;
  }
  return d + "Z";
}

// ---------------------------------------------------------------- typed text

export interface Style {
  size: number;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  color: RGBA;
  background: RGBA | null;
}

function argb(v: number): RGBA {
  return [(v >>> 16) & 255, (v >>> 8) & 255, v & 255, (v >>> 24) & 255];
}

function u32(b: Uint8Array) {
  return b.length >= 4 ? (b[0] | (b[1] << 8) | (b[2] << 16) | (b[3] << 24)) >>> 0 : 0;
}

function f32(b: Uint8Array) {
  return b.length >= 4 ? new DataView(b.buffer, b.byteOffset, 4).getFloat32(0, true) : 0;
}

/** Per-character styles. Later spans win, which matches how Samsung stacks them. */
export function charStyles(rt: RichText): Style[] {
  const n = rt.text.length;
  const base: Style = {
    size: 15,
    bold: false,
    italic: false,
    underline: false,
    strike: false,
    color: [37, 37, 37, 255],
    background: null,
  };
  const out: Style[] = new Array(n);
  for (let i = 0; i < n; i++) out[i] = { ...base };
  const apply = (s: Span, fn: (st: Style) => void) => {
    const end = Math.min(n, s.end);
    for (let i = Math.max(0, s.start); i < end; i++) fn(out[i]);
  };
  for (const s of rt.spans) {
    switch (s.type) {
      case 1: {
        const c = argb(u32(s.extra));
        apply(s, (st) => (st.color = c[3] ? c : base.color));
        break;
      }
      case 3: {
        const size = f32(s.extra);
        if (size > 1 && size < 400) apply(s, (st) => (st.size = size));
        break;
      }
      case 5:
        apply(s, (st) => (st.bold = s.extra[0] === 1));
        break;
      case 6:
        apply(s, (st) => (st.italic = s.extra[0] === 1));
        break;
      case 7:
        apply(s, (st) => (st.underline = s.extra[0] === 1));
        break;
      case 17: {
        const c = argb(u32(s.extra));
        apply(s, (st) => (st.background = c[3] ? c : null));
        break;
      }
      case 20:
        apply(s, (st) => (st.strike = s.extra[0] === 1));
        break;
    }
  }
  return out;
}

export interface ParaStyle {
  align: number;
  lineSpacing: number;
  indent: number;
  bullet: number;
  bulletValue: number;
}

export function paragraphStyles(rt: RichText, count: number): ParaStyle[] {
  const out: ParaStyle[] = [];
  for (let i = 0; i < count; i++) out.push({ align: 0, lineSpacing: 1.36, indent: 0, bullet: 0, bulletValue: 0 });
  const apply = (p: Paragraph, fn: (ps: ParaStyle) => void) => {
    for (let i = Math.max(0, p.start); i < Math.min(count, Math.max(p.end, p.start + 1)); i++) fn(out[i]);
  };
  for (const p of rt.paragraphs) {
    if (p.type === 2) apply(p, (ps) => (ps.indent = u32(p.extra)));
    else if (p.type === 3) apply(p, (ps) => (ps.align = u32(p.extra)));
    else if (p.type === 4) {
      const kind = p.extra[0];
      const v = f32(p.extra.subarray(4));
      if (kind === 1 && v > 0.5 && v < 4) apply(p, (ps) => (ps.lineSpacing = v));
    } else if (p.type === 5) {
      const kind = u32(p.extra);
      const val = u32(p.extra.subarray(4));
      apply(p, (ps) => {
        ps.bullet = kind;
        ps.bulletValue = val;
      });
    }
  }
  return out;
}

export function bulletText(ps: ParaStyle): string {
  switch (ps.bullet) {
    case 1:
      return "➤";
    case 2:
      return ps.bulletValue ? "☑" : "☐";
    case 3:
      return "◆";
    case 4: {
      // Numbered lists change style with depth: 1. → A. → a. → 1. …
      const n = ps.bulletValue || 1;
      const depth = ps.indent % 3;
      if (depth === 1) return `${String.fromCharCode(64 + Math.min(26, n))}.`;
      if (depth === 2) return `${String.fromCharCode(96 + Math.min(26, n))}.`;
      return `${n}.`;
    }
    case 5:
      return String.fromCharCode(0x2460 + Math.max(0, (ps.bulletValue || 1) - 1));
    case 6:
      return `${String.fromCharCode(96 + Math.min(26, ps.bulletValue || 1))}.`;
    case 7:
      return `${roman(ps.bulletValue || 1)}.`;
    case 8:
      return "•";
    default:
      return "";
  }
}

function roman(n: number) {
  const t: [number, string][] = [[10, "x"], [9, "ix"], [5, "v"], [4, "iv"], [1, "i"]];
  let s = "";
  for (const [v, r] of t) while (n >= v) (s += r), (n -= v);
  return s;
}

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Lays out text[from, to) inside `box`, appending runs to `out`. Paragraph indices are
 * global over the whole text, so styles stay attached to the right paragraph even when
 * the text is cut into page sections.
 */
export function layoutText(
  rt: RichText,
  from: number,
  to: number,
  box: Box,
  scale: number,
  measure: Measure,
  out: SceneItem[],
  obstacles: [number, number][] = [],
) {
  const clear = (top: number, h: number) => {
    for (let moved = true, guard = 0; moved && guard < 20; guard++) {
      moved = false;
      for (const [a, b] of obstacles) {
        if (top < b && top + h > a) {
          top = b + 4 * scale;
          moved = true;
        }
      }
    }
    return top;
  };
  const text = rt.text;
  const styles = charStyles(rt);
  const paraStarts: number[] = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === "\n") paraStarts.push(i + 1);
  const paras = paragraphStyles(rt, paraStarts.length);
  const inlineAt = new Map(rt.inline.map((o) => [o.index, o.object]));

  const [ml, mt, mr] = rt.margins;
  const left = box.x + ml * scale;
  const right = box.x + box.w - mr * scale;
  let y = box.y + mt * scale;

  let p = paraStarts.findIndex((s, k) => s <= from && (k + 1 >= paraStarts.length || paraStarts[k + 1] > from));
  if (p < 0) p = 0;
  let i = from;
  while (i < to && p < paraStarts.length) {
    const ps = paras[p];
    const paraEnd = Math.min(to, p + 1 < paraStarts.length ? paraStarts[p + 1] - 1 : text.length);
    const indent = (ps.indent * 24 + (ps.bullet ? 22 : 0)) * scale;
    const lineLeft = left + indent;
    const maxW = Math.max(10, right - lineLeft);

    // Tokens: words with their trailing spaces, keeping style boundaries.
    type Tok = { s: string; st: Style; w: number };
    const tokens: Tok[] = [];
    const inlineImgs: { at: number; obj: ImageObject }[] = [];
    let j = i;
    while (j < paraEnd) {
      const ch = text[j];
      if (ch === "￼") {
        const obj = inlineAt.get(j);
        if (obj && obj.kind === "image") inlineImgs.push({ at: tokens.length, obj });
        j++;
        continue;
      }
      if (ch === "​" || ch === "\r") {
        j++;
        continue;
      }
      const st = styles[j];
      const isSpace = ch === " ";
      // Grow a word (same style, no CJK — each CJK character breaks on its own), then
      // swallow its trailing spaces.
      let k = j + 1;
      if (!isSpace) {
        while (k < paraEnd && text[k] !== " " && text[k] !== "￼" && sameStyle(styles[k], st) && !isCJK(text[k]) && !isCJK(text[k - 1])) k++;
      }
      while (k < paraEnd && text[k] === " " && sameStyle(styles[k], st)) k++;
      const s = text.slice(j, k).replace(/​/g, "");
      tokens.push({ s, st, w: measure(s, fontCss(st.size * scale, st.bold, st.italic)) });
      j = k;
    }

    // A ticked checkbox item is struck through and greyed out, as in the app.
    if (ps.bullet === 2 && ps.bulletValue) {
      for (const t of tokens) t.st = { ...t.st, strike: true, color: [170, 170, 170, 255] };
    }
    const emptySize = (styles[Math.min(i, styles.length - 1)]?.size ?? 15) * scale;
    const bullet = bulletText(ps);

    // Inline images sit on their own lines, scaled to fit the text width.
    const flushImages = (atTok: number) => {
      for (const im of inlineImgs.filter((m) => m.at === atTok)) {
        const r = im.obj.rect;
        let w = (r.x1 - r.x0) * scale;
        let h = (r.y1 - r.y0) * scale;
        if (w > maxW) {
          h *= maxW / w;
          w = maxW;
        }
        out.push({ kind: "image", x: lineLeft, y, w, h, mediaId: im.obj.mediaId, crop: im.obj.crop ?? null, angle: 0 });
        y += h + 6 * scale;
      }
    };

    if (!tokens.length) {
      flushImages(0);
      if (!inlineImgs.length) y = clear(y, emptySize * ps.lineSpacing) + emptySize * ps.lineSpacing;
    } else {
      let t = 0;
      let first = true;
      while (t < tokens.length) {
        flushImages(t);
        // Fill one line.
        const line: Tok[] = [];
        let w = 0;
        while (t < tokens.length) {
          const tok = tokens[t];
          const trimmed = tok.s.replace(/ +$/, "");
          const tw = trimmed === tok.s ? tok.w : measure(trimmed, fontCss(tok.st.size * scale, tok.st.bold, tok.st.italic));
          if (line.length && w + tw > maxW) break;
          if (!line.length && tw > maxW) {
            // A single word wider than the line: break it by characters.
            let cut = tok.s.length - 1;
            while (cut > 1 && measure(tok.s.slice(0, cut), fontCss(tok.st.size * scale, tok.st.bold, tok.st.italic)) > maxW) cut--;
            const head = tok.s.slice(0, cut);
            line.push({ s: head, st: tok.st, w: measure(head, fontCss(tok.st.size * scale, tok.st.bold, tok.st.italic)) });
            const rest = tok.s.slice(cut);
            tokens[t] = { s: rest, st: tok.st, w: measure(rest, fontCss(tok.st.size * scale, tok.st.bold, tok.st.italic)) };
            w = maxW;
            break;
          }
          line.push(tok);
          w += tok.w;
          t++;
        }
        const lineSize = Math.max(...line.map((l) => l.st.size)) * scale;
        const ascent = lineSize * 0.95;
        const lineH = lineSize * ps.lineSpacing;
        y = clear(y, lineH);
        const baseline = y + ascent + (lineH - lineSize * 1.2) / 2;
        let contentW = 0;
        for (let k = 0; k < line.length; k++) {
          contentW += k === line.length - 1 ? measure(line[k].s.replace(/ +$/, ""), fontCss(line[k].st.size * scale, line[k].st.bold, line[k].st.italic)) : line[k].w;
        }
        let x = lineLeft;
        if (ps.align === 2) x = lineLeft + (maxW - contentW) / 2;
        else if (ps.align === 1) x = lineLeft + maxW - contentW;
        if (first && bullet) {
          const bs = (line[0]?.st.size ?? 15) * scale;
          out.push(run(bullet, lineLeft - 20 * scale, baseline, { ...line[0].st, background: null, underline: false, strike: false }, bs, measure(bullet, fontCss(bs, false, false))));
        }
        for (const tok of line) {
          out.push(run(tok.s, x, baseline, tok.st, tok.st.size * scale, tok.w));
          x += tok.w;
        }
        y += lineH;
        first = false;
      }
      flushImages(tokens.length);
    }
    if (y > box.y + box.h + 2000) break; // runaway guard
    i = paraEnd + 1;
    p++;
  }
}

function run(s: string, x: number, y: number, st: Style, size: number, width: number): TextRun {
  return {
    kind: "text",
    x,
    y,
    text: s,
    size,
    bold: st.bold,
    italic: st.italic,
    underline: st.underline,
    strike: st.strike,
    color: st.color,
    background: st.background,
    width,
  };
}

function sameStyle(a: Style, b: Style) {
  return (
    a === b ||
    (a.size === b.size &&
      a.bold === b.bold &&
      a.italic === b.italic &&
      a.underline === b.underline &&
      a.strike === b.strike &&
      a.color.join() === b.color.join() &&
      (a.background?.join() ?? "") === (b.background?.join() ?? ""))
  );
}

function isCJK(ch: string | undefined) {
  if (!ch) return false;
  const c = ch.charCodeAt(0);
  return (c >= 0x3000 && c <= 0x9fff) || (c >= 0xac00 && c <= 0xd7af) || (c >= 0xf900 && c <= 0xfaff);
}

/** Where a PDF item lands once the source page's shape is known (fit items keep its shape). */
export function placePdf(it: PdfItem, srcW: number, srcH: number): { x: number; y: number; w: number; h: number } {
  if (!it.fit || !(srcW > 0 && srcH > 0)) return { x: it.x, y: it.y, w: it.w, h: it.h };
  return { x: it.x, y: it.y, w: it.w, h: (it.w * srcH) / srcW };
}

/** Plain text of the whole note, for copy / .txt / Markdown export. */
export function plainText(note: Note): string {
  const parts: string[] = [];
  if (note.title) parts.push(note.title);
  if (note.body) parts.push(note.body.text.replace(/[￼​]/g, "").replace(/\n{3,}/g, "\n\n").trim());
  for (const p of note.pages) for (const o of p.objects) if (o.kind === "text") parts.push(o.text.text.trim());
  return parts.filter(Boolean).join("\n\n");
}
