// Draws pages of a note's imported PDF to bitmaps with pdf.js (Apache-2.0), for the
// on-screen viewer, PNG export, Markdown/Word page pictures and as a fallback when a PDF
// can't be copied into our PDF as vectors (encrypted files). Browser only, loaded on demand;
// the legacy build keeps older Safari working. Assets (CMaps for Asian-language PDFs, image
// decoders for scanned pages) are served from /pdfjs/, copied by scripts/copy-pdfjs-assets.mjs.

import type { PDFDocumentProxy } from "pdfjs-dist";

type PdfJs = typeof import("pdfjs-dist/legacy/build/pdf.mjs");

let lib: Promise<PdfJs> | null = null;

let assets = { cMapUrl: "/pdfjs/cmaps/", wasmUrl: "/pdfjs/wasm/" };
/** Where pdf.js finds its CMaps and image decoders (copied from pdfjs-dist); defaults to /pdfjs/. */
export function setPdfjsAssets(next: Partial<typeof assets>) {
  assets = { ...assets, ...next };
}

function pdfjs(): Promise<PdfJs> {
  lib ??= import("pdfjs-dist/legacy/build/pdf.mjs").then((m) => {
    m.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/legacy/build/pdf.worker.min.mjs", import.meta.url).toString();
    return m;
  });
  return lib;
}

export async function openPdf(bytes: Uint8Array): Promise<PDFDocumentProxy> {
  const m = await pdfjs();
  return m.getDocument({
    // pdf.js takes ownership of the buffer it is given; keep the note's copy intact.
    data: bytes.slice(),
    cMapUrl: assets.cMapUrl,
    cMapPacked: true,
    wasmUrl: assets.wasmUrl,
    enableXfa: false,
  }).promise;
}

export function closePdf(doc: PDFDocumentProxy | null | undefined) {
  void doc?.loadingTask.destroy();
}

export interface RenderedPdfPage {
  canvas: HTMLCanvasElement;
  /** Size of the source page in PDF points (after its own rotation). */
  w: number;
  h: number;
}

/** Renders page `index` (zero-based) about `widthPx` pixels wide, on white. */
export async function renderPdfPage(doc: PDFDocumentProxy, index: number, widthPx: number): Promise<RenderedPdfPage> {
  const page = await doc.getPage(Math.min(doc.numPages, index + 1));
  const base = page.getViewport({ scale: 1 });
  // Keep the bitmap within what every browser's canvas allows.
  const scale = Math.min(widthPx / base.width, 8000 / base.width, 8000 / base.height);
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(viewport.width));
  canvas.height = Math.max(1, Math.round(viewport.height));
  await page.render({ canvas, viewport, background: "#ffffff" }).promise;
  page.cleanup();
  return { canvas, w: base.width, h: base.height };
}

/** One page as PNG bytes (for the PDF export's fallback when the file can't be copied). */
export async function pdfPagePng(bytes: Uint8Array, index: number, widthPx: number): Promise<{ png: Uint8Array; w: number; h: number } | null> {
  let doc: PDFDocumentProxy | null = null;
  try {
    doc = await openPdf(bytes);
    const r = await renderPdfPage(doc, index, widthPx);
    const blob = await new Promise<Blob | null>((res) => r.canvas.toBlob(res, "image/png"));
    if (!blob) return null;
    return { png: new Uint8Array(await blob.arrayBuffer()), w: r.w, h: r.h };
  } catch {
    return null;
  } finally {
    void doc?.loadingTask.destroy();
  }
}
