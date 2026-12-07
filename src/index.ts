// Public API.
export { parseSdocx } from "./parse";
export type { Note, Page, PageObject, Stroke, TextBox, ImageObject, ShapeObject, RichText, Span, Paragraph, MediaFile, RGBA, Rect } from "./parse";
export { FormatError } from "./reader";
export { buildScenes, plainText, setNoteFont, textScale } from "./scene";
export type { Scene, SceneItem, TextRun, InkItem, ImageItem, ShapeItem, Measure } from "./scene";
export { sceneToSvg } from "./svg";
export { scenesToPdf } from "./pdf";
export { decodeMedia, renderToCanvas } from "./canvas";
