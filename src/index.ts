// Public API.
export { parseSdocx } from "./parse";
export type { Note, Page, PageObject, Stroke, TextBox, ImageObject, ShapeObject, RichText, Span, Paragraph, MediaFile, RGBA, Rect } from "./parse";
export { FormatError } from "./reader";
export { buildScenes, plainText, setNoteFont, textScale } from "./scene";
export { placePdf } from "./scene";
export type { Scene, SceneItem, TextRun, InkItem, ImageItem, ShapeItem, PdfItem, Measure } from "./scene";
export type { PdfBackground } from "./parse";
export { sceneToSvg } from "./svg";
export { scenesToPdf, loadNoteFonts } from "./pdf";
export { setPdfjsAssets } from "./pdfjs";
export type { NoteFonts, PdfHooks, PdfResult } from "./pdf";
export { decodeMedia, decodePdfPages, renderToCanvas } from "./canvas";
export { imageSize } from "./image";
