// Scene -> PDF. Everything that can be vector is vector:
// - handwriting, shapes and highlighter are paths (crisp at any zoom);
// - typed text is real text set in an embedded, subsetted Roboto (the font Samsung Notes
//   uses), so it can be searched, selected and copied; runs Roboto can't show (Chinese,
//   Japanese, Korean, emoji, the list symbols) fall back to a high-resolution text layer;
// - a page of an imported PDF is copied in as a vector form (its own text stays text) with
//   the ink drawn on top; only a PDF we can't copy (encrypted) is drawn as a bitmap;
// - photos are embedded as they are, cropped the way they were cropped in the app.

import fontkit from "@pdf-lib/fontkit";
import {
  BlendMode,
  clip,
  degrees,
  endPath,
  PDFDocument,
  popGraphicsState,
  pushGraphicsState,
  rectangle,
  rgb as pdfRgb,
  rotateDegrees,
  setCharacterSqueeze,
  translate,
  type PDFEmbeddedPage,
  type PDFFont,
  type PDFImage,
  type PDFPage,
} from "pdf-lib";
import type { Note, RGBA } from "./parse";
import { fontCss, placePdf, type Scene, type TextRun } from "./scene";
import { imageSize, isPdf } from "./image";

/** Width in points of an A4 page; pages without an imported PDF are scaled to it. */
export const A4_WIDTH_PT = 595.28;
/** Pixels per PDF point for the fallback text layer (3 ≈ 216 dpi). */
const TEXT_RES = 3;

export interface NoteFonts {
  regular: Uint8Array;
  bold: Uint8Array;
  italic: Uint8Array;
  boldItalic: Uint8Array;
}

export interface PdfHooks {
  /** Roboto faces for real text; without them all typed text goes to the bitmap layer. */
  fonts?: NoteFonts | null;
  /** Draws text runs to a transparent PNG (w × h page units at `scale` px per unit). */
  rasterRuns?: (runs: TextRun[], w: number, h: number, scale: number) => Promise<Uint8Array>;
  /** Draws one page of a PDF to PNG, for PDFs that can't be copied in as vectors. */
  rasterPdfPage?: (bytes: Uint8Array, index: number, widthPx: number) => Promise<{ png: Uint8Array; w: number; h: number } | null>;
}

export interface PdfResult {
  bytes: Uint8Array;
  /** Imported-PDF pages that had to be drawn as pictures, or couldn't be drawn at all. */
  pdfRasterised: number;
  pdfMissing: number;
}

const col = (c: RGBA) => pdfRgb(c[0] / 255, c[1] / 255, c[2] / 255);

let fontsPromise: Promise<NoteFonts | null> | null = null;
/** Roboto (Apache-2.0) from `base` (default /fonts/roboto/), fetched once on the first PDF export. */
export function loadNoteFonts(base = "/fonts/roboto/"): Promise<NoteFonts | null> {
  fontsPromise ??= (async () => {
    try {
      const get = async (f: string) => {
        const r = await fetch(`${base}${f}`);
        if (!r.ok) throw new Error(`${f}: ${r.status}`);
        return new Uint8Array(await r.arrayBuffer());
      };
      const [regular, bold, italic, boldItalic] = await Promise.all(["Roboto-Regular.ttf", "Roboto-Bold.ttf", "Roboto-Italic.ttf", "Roboto-BoldItalic.ttf"].map(get));
      return { regular, bold, italic, boldItalic };
    } catch {
      fontsPromise = null; // try again next time; this export uses the text layer
      return null;
    }
  })();
  return fontsPromise;
}

// ---------------------------------------------------------------- imported PDFs

interface SourcePdf {
  doc: PDFDocument | null;
  bytes: Uint8Array;
}

interface PlacedSource {
  embedded: PDFEmbeddedPage | null;
  /** Page size as displayed (after /Rotate), in points. */
  w: number;
  h: number;
  rotate: number;
}

class PdfSources {
  private docs = new Map<number, SourcePdf | null>();
  private pages = new Map<string, PlacedSource | null>();
  constructor(private out: PDFDocument, private note: Note) {}

  async doc(mediaId: number): Promise<SourcePdf | null> {
    if (this.docs.has(mediaId)) return this.docs.get(mediaId)!;
    const m = this.note.media.get(mediaId);
    let src: SourcePdf | null = null;
    if (m && isPdf(m.bytes)) {
      try {
        const doc = await PDFDocument.load(m.bytes, { updateMetadata: false });
        // pdf-lib loads some damaged files without complaint; make sure the pages are there.
        if (!doc.getPageCount()) throw new Error("no pages");
        src = { doc, bytes: m.bytes };
      } catch {
        src = { doc: null, bytes: m.bytes }; // encrypted or damaged: rasterise instead
      }
    }
    this.docs.set(mediaId, src);
    return src;
  }

  /** Size of a source page (for choosing the output scale), without embedding it. */
  async size(mediaId: number, index: number): Promise<{ w: number; h: number } | null> {
    const src = await this.doc(mediaId);
    const page = src?.doc?.getPages()[index];
    if (!page) return null;
    const box = page.getCropBox();
    const rot = ((page.getRotation().angle % 360) + 360) % 360;
    return rot === 90 || rot === 270 ? { w: box.height, h: box.width } : { w: box.width, h: box.height };
  }

  async page(mediaId: number, index: number): Promise<PlacedSource | null> {
    const key = `${mediaId}:${index}`;
    if (this.pages.has(key)) return this.pages.get(key)!;
    let out: PlacedSource | null = null;
    const src = await this.doc(mediaId);
    const page = src?.doc?.getPages()[index];
    if (page) {
      try {
        const box = page.getCropBox();
        const embedded = await this.out.embedPage(page, { left: box.x, bottom: box.y, right: box.x + box.width, top: box.y + box.height });
        const rotate = ((page.getRotation().angle % 360) + 360) % 360;
        const sideways = rotate === 90 || rotate === 270;
        out = { embedded, w: sideways ? box.height : box.width, h: sideways ? box.width : box.height, rotate };
      } catch {
        out = null;
      }
    }
    this.pages.set(key, out);
    return out;
  }
}

/**
 * Points per page unit for the whole note. When an imported PDF page fills a note page
 * (the usual "annotate a PDF" note), the scale puts that PDF page back at its own size, so
 * an A4 or Letter handout comes out as A4 or Letter. Otherwise each page is A4 wide.
 */
async function noteScale(scenes: Scene[], sources: PdfSources): Promise<number | null> {
  let best: { k: number; key: number } | null = null;
  for (const s of scenes) {
    for (const it of s.items) {
      if (it.kind !== "pdf") continue;
      const size = await sources.size(it.mediaId, it.pageIndex);
      if (!size) continue;
      const p = placePdf(it, size.w, size.h);
      const ar = (a: number, b: number) => Math.max(a / b, b / a) - 1;
      const hostAr = s.width / s.height;
      if (ar(p.w / p.h, hostAr) > 0.1 && !it.fit) continue;
      const areaDiff = Math.abs(p.w * p.h - s.width * s.height) / (s.width * s.height);
      if (areaDiff > 0.35 && !it.fit) continue;
      if (ar(p.w / p.h, size.w / size.h) > 0.01) continue;
      const k = size.w / p.w;
      if (!best || areaDiff < best.key) best = { k, key: areaDiff };
    }
  }
  return best?.k ?? null;
}

// ---------------------------------------------------------------- main

export async function scenesToPdf(note: Note, scenes: Scene[], title: string, hooks: PdfHooks = {}): Promise<PdfResult> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(title, { showInWindowTitleBar: true });
  pdf.setProducer("Unstuck (browser-local Samsung Notes converter)");
  pdf.setCreator("Unstuck");
  if (note.created) pdf.setCreationDate(new Date(note.created));
  if (note.modified) pdf.setModificationDate(new Date(note.modified));

  const fonts = hooks.fonts ? await embedFonts(pdf, hooks.fonts) : null;
  const rasterRuns = hooks.rasterRuns ?? textLayerPng;
  const images = new Map<number, PDFImage | null>();
  const sources = new PdfSources(pdf, note);
  const noteK = await noteScale(scenes, sources);
  const fallbackPages = new Map<string, { img: PDFImage; w: number; h: number } | null>();
  let pdfRasterised = 0;
  let pdfMissing = 0;

  for (const scene of scenes) {
    const k = noteK ?? A4_WIDTH_PT / scene.width;
    const W = scene.width * k;
    const H = scene.height * k;
    const page = pdf.addPage([W, H]);
    page.drawRectangle({ x: 0, y: 0, width: W, height: H, color: col(scene.background) });

    // Imported PDF pages first, so everything else sits on top.
    for (const it of scene.items) {
      if (it.kind !== "pdf") continue;
      const src = await sources.page(it.mediaId, it.pageIndex);
      if (src?.embedded) {
        drawSourcePage(page, src, placePdf(it, src.w, src.h), k, H);
        continue;
      }
      const key = `${it.mediaId}:${it.pageIndex}`;
      if (!fallbackPages.has(key)) {
        const m = note.media.get(it.mediaId);
        let got: { img: PDFImage; w: number; h: number } | null = null;
        if (m && isPdf(m.bytes) && hooks.rasterPdfPage) {
          const r = await hooks.rasterPdfPage(m.bytes, it.pageIndex, Math.min(3000, it.w * k * 3));
          if (r) got = { img: await pdf.embedPng(r.png), w: r.w, h: r.h };
        }
        fallbackPages.set(key, got);
        if (got) pdfRasterised++;
        else pdfMissing++;
      }
      const fb = fallbackPages.get(key);
      if (fb) {
        const p = placePdf(it, fb.w, fb.h);
        page.drawImage(fb.img, { x: p.x * k, y: H - (p.y + p.h) * k, width: p.w * k, height: p.h * k });
      }
    }

    // Typed text Roboto can't show goes onto one transparent bitmap layer.
    const runs = scene.items.filter((i): i is TextRun => i.kind === "text");
    const rasterOnly = runs.filter((r) => !fonts || !fonts.covers(r));
    if (rasterOnly.length) {
      const layer = await rasterRuns(rasterOnly, scene.width, scene.height, k * TEXT_RES);
      const img = await pdf.embedPng(layer);
      page.drawImage(img, { x: 0, y: 0, width: W, height: H });
    }

    for (const it of scene.items) {
      if (it.kind === "text") {
        if (fonts && fonts.covers(it)) drawRun(page, it, fonts, k, H);
      } else if (it.kind === "image") {
        let img = images.get(it.mediaId);
        if (img === undefined) {
          img = await embedMedia(pdf, note, it.mediaId);
          images.set(it.mediaId, img);
        }
        if (img) drawPicture(page, img, it, k, H, note);
      } else if (it.kind === "shape") {
        drawPath(page, it.d, k, H, { fill: it.fill, stroke: it.stroke, width: it.width });
      } else if (it.kind === "ink") {
        drawPath(page, it.d, k, H, { fill: it.color, stroke: null, width: 0, multiply: it.highlighter });
      }
    }
  }
  return { bytes: await pdf.save(), pdfRasterised, pdfMissing };
}

function drawSourcePage(page: PDFPage, src: PlacedSource, p: { x: number; y: number; w: number; h: number }, k: number, H: number) {
  const e = src.embedded!;
  const x = p.x * k;
  const y = H - (p.y + p.h) * k;
  const w = p.w * k;
  const h = p.h * k;
  // The form is the unrotated page; turn it the way the source page is shown.
  if (src.rotate === 90) page.drawPage(e, { x, y: y + h, width: h, height: w, rotate: degrees(-90) });
  else if (src.rotate === 180) page.drawPage(e, { x: x + w, y: y + h, width: w, height: h, rotate: degrees(180) });
  else if (src.rotate === 270) page.drawPage(e, { x: x + w, y, width: h, height: w, rotate: degrees(90) });
  else page.drawPage(e, { x, y, width: w, height: h });
}

// ---------------------------------------------------------------- text

interface EmbeddedFonts {
  pick(r: TextRun): PDFFont;
  covers(r: TextRun): boolean;
}

/** What a run is drawn with: tabs and no-break spaces as spaces, invisible marks dropped. */
const pdfText = (s: string) => s.replace(/[\t ]/g, " ").replace(/[​￼‎‏]/g, "");

async function embedFonts(pdf: PDFDocument, f: NoteFonts): Promise<EmbeddedFonts | null> {
  try {
    pdf.registerFontkit(fontkit);
    const faces = {
      regular: await pdf.embedFont(f.regular, { subset: true }),
      bold: await pdf.embedFont(f.bold, { subset: true }),
      italic: await pdf.embedFont(f.italic, { subset: true }),
      boldItalic: await pdf.embedFont(f.boldItalic, { subset: true }),
    };
    // Glyph coverage, from the same font files (all four faces share Roboto's character set).
    const probe = fontkit.create(f.regular as never) as unknown as { hasGlyphForCodePoint(c: number): boolean };
    const known = new Map<number, boolean>();
    const has = (cp: number) => {
      let v = known.get(cp);
      if (v === undefined) known.set(cp, (v = cp === 32 || probe.hasGlyphForCodePoint(cp)));
      return v;
    };
    return {
      pick: (r) => (r.bold && r.italic ? faces.boldItalic : r.bold ? faces.bold : r.italic ? faces.italic : faces.regular),
      covers: (r) => {
        for (const ch of pdfText(r.text)) if (!has(ch.codePointAt(0)!)) return false;
        return true;
      },
    };
  } catch {
    return null;
  }
}

function drawRun(page: PDFPage, r: TextRun, fonts: EmbeddedFonts, k: number, H: number) {
  const text = pdfText(r.text);
  if (!text.trim() && !r.background && !r.underline && !r.strike) return;
  const font = fonts.pick(r);
  const size = r.size * k;
  const x = r.x * k;
  const base = H - r.y * k;
  const rotated = !!r.rotate;
  if (rotated) {
    const [a, cx, cy] = r.rotate!;
    const px = cx * k;
    const py = H - cy * k;
    page.pushOperators(pushGraphicsState(), translate(px, py), rotateDegrees(-a), translate(-px, -py));
  }
  if (r.background) {
    page.drawRectangle({ x, y: base - r.size * 0.3 * k, width: r.width * k, height: r.size * 1.25 * k, color: col(r.background), opacity: r.background[3] / 255 });
  }
  if (text.trim()) {
    // Stretch or squeeze so the run fills exactly the width the layout measured in the
    // browser; line breaks and alignment then match the viewer.
    const natural = font.widthOfTextAtSize(text, size);
    const target = r.width * k;
    const tz = natural > 0 && target > 0 ? Math.max(80, Math.min(120, (target / natural) * 100)) : 100;
    const squeeze = Math.abs(tz - 100) > 0.2;
    if (squeeze) page.pushOperators(pushGraphicsState(), setCharacterSqueeze(tz));
    page.drawText(text, { x, y: base, size, font, color: col(r.color), opacity: r.color[3] / 255 });
    if (squeeze) page.pushOperators(popGraphicsState());
  }
  const lw = Math.max(1, r.size / 14) * k;
  if (r.underline) page.drawRectangle({ x, y: base - r.size * 0.12 * k - lw, width: r.width * k, height: lw, color: col(r.color), opacity: r.color[3] / 255 });
  if (r.strike) page.drawRectangle({ x, y: base + r.size * 0.3 * k - lw, width: r.width * k, height: lw, color: col(r.color), opacity: r.color[3] / 255 });
  if (rotated) page.pushOperators(popGraphicsState());
}

// ---------------------------------------------------------------- pictures and paths

function drawPicture(page: PDFPage, img: PDFImage, it: { x: number; y: number; w: number; h: number; mediaId: number; crop: { x0: number; y0: number; x1: number; y1: number } | null; angle: number }, k: number, H: number, note: Note) {
  const x = it.x * k;
  const y = H - (it.y + it.h) * k;
  const w = it.w * k;
  const h = it.h * k;
  page.pushOperators(pushGraphicsState());
  if (it.angle) {
    const px = x + w / 2;
    const py = y + h / 2;
    page.pushOperators(translate(px, py), rotateDegrees(-it.angle), translate(-px, -py));
  }
  const c = it.crop;
  const m = note.media.get(it.mediaId);
  const size = c && m ? imageSize(m.bytes) ?? { w: img.width, h: img.height } : null;
  if (c && size) {
    // Clip to the frame, then place the whole bitmap so the crop box fills it.
    const sx = w / (c.x1 - c.x0);
    const sy = h / (c.y1 - c.y0);
    page.pushOperators(rectangle(x, y, w, h), clip(), endPath());
    const top = H - (it.y * k - c.y0 * sy);
    page.drawImage(img, { x: x - c.x0 * sx, y: top - size.h * sy, width: size.w * sx, height: size.h * sy });
  } else page.drawImage(img, { x, y, width: w, height: h });
  page.pushOperators(popGraphicsState());
}

function drawPath(page: PDFPage, d: string, k: number, H: number, o: { fill: RGBA | null; stroke: RGBA | null; width: number; multiply?: boolean }) {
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
    if (typeof createImageBitmap === "undefined") return null;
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

