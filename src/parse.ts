// Samsung Notes .sdocx reader. Runs entirely in the browser (and in Node for tests).
//
// Format knowledge comes from the MIT-licensed reverse-engineering work in
// squ1dd13/sdocx2pdf, Downhillghost/Dietrich and bxff/samsung-notes-format. This is an
// independent TypeScript implementation; no code from GPL projects is used.

import { unzipSync } from "fflate";
import { FormatError, Reader } from "./reader";

export type RGBA = [number, number, number, number];

export interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface Stroke {
  kind: "stroke";
  /** x0,y0,x1,y1,... in page units. */
  points: Float64Array;
  pressures: Float32Array;
  color: RGBA;
  size: number;
  pen: string;
  fixedWidth: boolean;
}

export interface Span {
  type: number;
  start: number;
  end: number;
  extra: Uint8Array;
}

export interface Paragraph {
  type: number;
  start: number;
  end: number;
  extra: Uint8Array;
}

export interface InlineObject {
  index: number;
  object: PageObject;
}

export interface RichText {
  text: string;
  spans: Span[];
  paragraphs: Paragraph[];
  margins: [number, number, number, number];
  sections: [number, number][];
  inline: InlineObject[];
}

export interface TextBox {
  kind: "text";
  rect: Rect;
  angle: number;
  text: RichText;
}

export interface ImageObject {
  kind: "image";
  rect: Rect;
  angle: number;
  mediaId: number;
  /** Part of the source bitmap shown, in its pixels (a picture cropped in Samsung Notes). */
  crop: Rect | null;
}

export interface ShapeObject {
  kind: "shape";
  /** SVG path data in page units. */
  d: string;
  stroke: RGBA | null;
  width: number;
  fill: RGBA | null;
}

export type PageObject = Stroke | TextBox | ImageObject | ShapeObject;

/** A page of an imported PDF drawn under the page's ink (students annotating slides). */
export interface PdfBackground {
  /** Media bind id of the embedded PDF file. */
  mediaId: number;
  /** Zero-based page of that PDF. */
  pageIndex: number;
  /** Where the PDF page is drawn, in page units; null when the file gives no usable box
   *  (the PDF page is then fitted to the page width). */
  rect: Rect | null;
}

export interface Page {
  id: string;
  width: number;
  height: number;
  background: RGBA | null;
  /** Imported-PDF pages under this page, in drawing order (usually one). */
  pdfs: PdfBackground[];
  objects: PageObject[];
}

export interface MediaFile {
  id: number;
  name: string;
  bytes: Uint8Array;
}

export interface Note {
  title: string;
  body: RichText | null;
  /** Logical (text-layout) width of the note; pages are usually wider by a fixed ratio. */
  width: number;
  pages: Page[];
  media: Map<number, MediaFile>;
  created: number | null;
  modified: number | null;
  warnings: string[];
}

// ---------------------------------------------------------------- container

export function parseSdocx(zipBytes: Uint8Array): Note {
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(zipBytes);
  } catch {
    throw new FormatError("This file is not a Samsung Notes .sdocx (it is not a ZIP archive).");
  }

  const notePath = Object.keys(files).find((p) => p === "note.note" || p.endsWith("/note.note"));
  if (!notePath) {
    throw new FormatError("This archive has no note.note, so it is not a Samsung Notes document.");
  }
  const root = notePath.slice(0, notePath.length - "note.note".length);
  const at = (p: string) => files[root + p];
  const warnings: string[] = [];

  const media = parseMediaInfo(at("media/mediaInfo.dat"), (name) => at("media/" + name), warnings);
  const doc = parseNoteDoc(at("note.note"), warnings);

  const order = parsePageOrder(at("pageIdInfo.dat"));
  const pageIds = order.length
    ? order
    : Object.keys(files)
        .filter((p) => p.startsWith(root) && p.endsWith(".page"))
        .map((p) => p.slice(root.length, -5))
        .sort();

  const pages: Page[] = [];
  for (const id of pageIds) {
    const bytes = at(id + ".page");
    if (!bytes) {
      warnings.push(`Page ${id} is listed but missing from the archive.`);
      continue;
    }
    try {
      pages.push(parsePage(bytes, doc.strings, warnings));
    } catch (e) {
      warnings.push(`Page ${pages.length + 1} could not be read: ${(e as Error).message}`);
    }
  }

  // Samsung appends an empty trailing page to every export; drop trailing pages that carry
  // neither objects nor a slice of the typed body text (body sections map 1:1 to pages).
  const textPages = doc.body ? doc.body.sections.filter(([, len]) => len > 0).length : 0;
  while (pages.length > Math.max(1, textPages) && isBlank(pages[pages.length - 1])) pages.pop();

  return {
    title: doc.title,
    body: doc.body,
    width: doc.width,
    pages,
    media,
    created: doc.created,
    modified: doc.modified,
    warnings,
  };
}

function isBlank(p: Page) {
  return p.objects.length === 0 && p.pdfs.length === 0;
}

function parsePageOrder(bytes: Uint8Array | undefined): string[] {
  if (!bytes) return [];
  try {
    const r = new Reader(bytes);
    r.skip(32);
    const n = r.u16();
    const out: string[] = [];
    for (let i = 0; i < n; i++) {
      out.push(r.str16());
      r.skip(32);
    }
    return out;
  } catch {
    return [];
  }
}

function parseMediaInfo(
  bytes: Uint8Array | undefined,
  load: (name: string) => Uint8Array | undefined,
  warnings: string[],
): Map<number, MediaFile> {
  const out = new Map<number, MediaFile>();
  if (!bytes) return out;
  try {
    const r = new Reader(bytes);
    r.u32(); // format version
    const n = r.u16();
    for (let i = 0; i < n; i++) {
      const size = r.u32();
      const e = r.sub(size);
      const id = e.u32();
      const name = e.str16();
      const data = load(name);
      if (data) out.set(id, { id, name, bytes: data });
    }
  } catch (e) {
    warnings.push(`Media table could not be fully read: ${(e as Error).message}`);
  }
  return out;
}

// ---------------------------------------------------------------- note.note

interface NoteDoc {
  title: string;
  body: RichText | null;
  width: number;
  created: number | null;
  modified: number | null;
  strings: Map<number, string>;
}

function parseNoteDoc(bytes: Uint8Array | undefined, warnings: string[]): NoteDoc {
  const empty: NoteDoc = {
    title: "",
    body: null,
    width: 0,
    created: null,
    modified: null,
    strings: new Map(),
  };
  if (!bytes) return empty;
  const r = new Reader(bytes);
  const flexAt = r.u32();
  r.bitfield(); // property flags
  const fields = r.bitfield();
  r.u32(); // format version
  r.str16(); // note id
  r.u32(); // file revision
  const created = r.i64();
  const modified = r.i64();
  const width = r.u32();
  r.u32(); // height
  r.u32(); // horizontal padding
  r.u32(); // vertical padding
  r.u32(); // min format version
  const titleBytes = r.take(r.u32());
  const bodyBytes = r.take(r.u32());

  // The string table (pen names, advanced pen settings) sits among the optional fields.
  const strings = new Map<number, string>();
  try {
    r.pos = flexAt;
    if (fields & (1 << 0)) r.str16(); // app name
    if (fields & (1 << 1)) {
      // app version: major, minor, patch name
      r.u32();
      r.u32();
      r.str16();
    }
    if (fields & (1 << 2)) {
      r.str16();
      r.str16();
      r.str16();
      r.u32();
    }
    if (fields & (1 << 3)) r.skip(16);
    if (fields & (1 << 6)) r.str16();
    if (fields & (1 << 7)) r.u32();
    if (fields & (1 << 9)) r.skip(12);
    if (fields & (1 << 10)) {
      const size = r.u32();
      if (size > 0) {
        const s = r.sub(size);
        const n = s.u16();
        for (let i = 0; i < n; i++) {
          const id = s.u32();
          strings.set(id, s.str16());
        }
      }
    }
  } catch (e) {
    warnings.push(`Pen name table could not be read: ${(e as Error).message}`);
  }

  const readText = (b: Uint8Array, what: string): RichText | null => {
    if (!b.length) return null;
    try {
      return parseTextObject(b);
    } catch (e) {
      warnings.push(`The note ${what} could not be read: ${(e as Error).message}`);
      return null;
    }
  };
  const title = readText(titleBytes, "title");
  const body = readText(bodyBytes, "body text");

  return {
    title: (title?.text ?? "").trim(),
    body: body && body.text.replace(/[\s​]/g, "").length ? body : body?.inline.length ? body : null,
    width,
    created: toMillis(created),
    modified: toMillis(modified),
    strings,
  };
}

function toMillis(micros: number): number | null {
  const ms = micros / 1000;
  // Sanity window: 2000-01-01 .. 2100-01-01.
  return ms > 946684800000 && ms < 4102444800000 ? ms : null;
}

/** A serialized text object (title/body in note.note): base + shape-base + shape records. */
function parseTextObject(bytes: Uint8Array): RichText | null {
  const r = new Reader(bytes);
  let text: RichText | null = null;
  while (r.left >= 6) {
    const start = r.pos;
    const size = r.u32();
    const type = r.u16();
    if (size < 6 || start + size > r.end) break;
    if (type === 7) text = parseShapeRecord(new Reader(bytes, start, start + size)).text;
    r.pos = start + size;
  }
  return text;
}

// ---------------------------------------------------------------- .page

function parsePage(bytes: Uint8Array, strings: Map<number, string>, warnings: string[]): Page {
  const r = new Reader(bytes);
  const layerOffset = r.u32();
  const propertyOffset = r.u32();
  r.bitfield(); // text-only flag
  const mask = r.bitfield();

  r.u32(); // orientation
  const width = r.u32();
  const height = r.u32();
  r.u32(); // offset x
  r.u32(); // offset y
  const id = r.str16();
  r.i64(); // modified
  const formatVersion = r.u32();
  r.u32(); // min format version

  // Optional page properties, in mask-bit order.
  r.pos = propertyOffset;
  let background: RGBA | null = null;
  const pdfs: PdfBackground[] = [];
  let propsEnd = -1;
  try {
    if (mask & 0x1) r.skip(32);
    if (mask & 0x2) {
      const n = r.u16();
      for (let i = 0; i < n; i++) r.str16();
    }
    if (mask & 0x4) r.str16();
    if (mask & 0x8) r.u32();
    if (mask & 0x10) r.u32();
    if (mask & 0x20) background = argb(r.u32());
    if (mask & 0x40) r.u32();
    if (mask & 0x80) r.u32();
    if (mask & 0x100) {
      const n = r.u16();
      for (let i = 0; i < n; i++) {
        const fileId = r.i32();
        const pageIndex = r.i32();
        // Newer files store the box as four int32, older ones (< 2034) as four float32.
        const box = formatVersion >= 2034 ? [r.i32(), r.i32(), r.i32(), r.i32()] : [r.f32(), r.f32(), r.f32(), r.f32()];
        const [x0, y0, x1, y1] = box;
        const ok = box.every((v) => Number.isFinite(v) && Math.abs(v) < 1e6) && x1 - x0 > 1 && y1 - y0 > 1;
        if (fileId >= 0 && pageIndex >= 0) pdfs.push({ mediaId: fileId, pageIndex, rect: ok ? { x0, y0, x1, y1 } : null });
      }
    }
    if (mask & 0x200) r.u32();
    if (mask & 0x400) {
      const n = r.u32();
      const recordSize = r.u16();
      r.skip(n * recordSize);
    }
    if (mask & 0x800) r.u32();
    if (mask & 0x1000) r.u32();
    if (mask & 0x40000) {
      const n = r.u32();
      for (let i = 0; i < n; i++) {
        r.u32();
        r.skip(r.u32());
      }
    }
    if (!(mask & ~0x41fff)) propsEnd = r.pos;
  } catch {
    propsEnd = -1;
  }

  // Classic pages point straight at the layer section. One variant instead points at a
  // 60-byte opaque trailer; there the layer section starts where the properties end.
  let layerAt = layerOffset;
  if (layerOffset >= bytes.length - 60 && propsEnd > 0) layerAt = propsEnd;

  const objects: PageObject[] = [];
  const L = new Reader(bytes, layerAt);
  const layerCount = L.u16();
  L.u16(); // current layer
  const layers: { n: number; hidden: boolean; objects: PageObject[] }[] = [];
  for (let i = 0; i < layerCount; i++) {
    const start = L.pos;
    const headerSize = L.u32();
    L.u32(); // metadata offset
    const flags1 = L.bitfield();
    L.bitfield(); // metadata mask
    const n = L.u32();
    L.pos = start + headerSize;
    const count = L.u32();
    const list: PageObject[] = [];
    for (let k = 0; k < count; k++) readObject(L, strings, list, warnings);
    L.skip(32); // layer hash
    layers.push({ n, hidden: (flags1 & 1) !== 0, objects: list });
  }
  layers.sort((a, b) => a.n - b.n);
  for (const l of layers) if (!l.hidden) objects.push(...l.objects);

  return { id, width, height, background, pdfs, objects };
}

function argb(v: number): RGBA {
  return [(v >>> 16) & 255, (v >>> 8) & 255, v & 255, (v >>> 24) & 255];
}

/** One object record (plus its children, for containers) appended to `out`. */
function readObject(r: Reader, strings: Map<number, string>, out: PageObject[], warnings: string[]) {
  const type = r.u8();
  const children = r.u16();
  const size = r.u32();
  if (size < 32) throw new FormatError(`object of ${size} bytes`);
  const payload = r.sub(size - 32);
  r.skip(32); // object hash
  try {
    const obj = decodeObject(type, payload, strings);
    if (obj) out.push(obj);
  } catch (e) {
    if (warnings.length < 20) warnings.push(`An object of type ${type} was skipped: ${(e as Error).message}`);
  }
  for (let i = 0; i < children; i++) readObject(r, strings, out, warnings);
}

interface Records {
  base?: Reader;
  stroke?: Reader;
  imageOwn?: Reader;
  shapeBase?: Reader;
  shape?: Reader;
  line?: Reader;
}

export function splitRecords(r: Reader): Records {
  const out: Records = {};
  while (r.left >= 6) {
    const start = r.pos;
    const size = r.u32();
    const type = r.u16();
    if (size < 6 || start + size > r.end) throw new FormatError(`bad record size ${size}`);
    const rec = new Reader(r.bytes, start, start + size);
    if (type === 0) out.base = rec;
    else if (type === 1) out.stroke = rec;
    else if (type === 3) out.imageOwn = rec;
    else if (type === 6) out.shapeBase = rec;
    else if (type === 7) out.shape = rec;
    else if (type === 8) out.line = rec;
    r.pos = start + size;
  }
  return out;
}

export function decodeObject(type: number, payload: Reader, strings: Map<number, string>): PageObject | null {
  if (type !== 1 && type !== 2 && type !== 3 && type !== 7 && type !== 8) return null;
  const recs = splitRecords(payload);
  if (type === 1) return recs.stroke ? parseStroke(recs.stroke, strings) : null;
  if (type === 8) {
    if (!recs.line) return null;
    const d = parseLineGeometry(recs.line);
    const line = recs.shapeBase ? parseLineStyle(recs.shapeBase) : { color: null, width: 0, styled: false };
    return { kind: "shape", d, stroke: line.color ?? [0, 0, 0, 255], width: line.width || 4, fill: null };
  }
  const base = recs.base ? parseBase(recs.base) : null;
  if (!base || !recs.shape) return null;
  const shape = parseShapeRecord(recs.shape);
  if (type === 7) {
    if (!shape.path) return null;
    const line = recs.shapeBase ? parseLineStyle(recs.shapeBase) : { color: null, width: 0, styled: false };
    // A line style without a colour effect draws in the default black.
    const stroke: RGBA | null = line.color ?? (line.styled && line.width > 0 ? [0, 0, 0, 255] : null);
    if (!stroke && !shape.fill) return null;
    return { kind: "shape", d: shape.path, stroke, width: line.width || 4, fill: shape.fill };
  }
  if (type === 2 && shape.text) return { kind: "text", rect: base.rect, angle: base.angle, text: shape.text };
  if (type === 3 && shape.imageId !== null)
    return { kind: "image", rect: base.rect, angle: base.angle, mediaId: shape.imageId, crop: recs.imageOwn ? parseImageCrop(recs.imageOwn) : null };
  return null;
}

/** Flag-block header shared by every record: size, type, flex offset, two bitfields. */
function header(r: Reader) {
  const start = r.pos;
  r.u32();
  r.u16();
  const flex = r.u32();
  const props = r.bitfield();
  const fields = r.bitfield();
  return { start, flex, props, fields };
}

function parseBase(r: Reader) {
  const h = header(r);
  r.u32(); // format version
  r.str8(); // uuid
  r.i64(); // modified
  const rect = { x0: r.f64(), y0: r.f64(), x1: r.f64(), y1: r.f64() };
  let angle = 0;
  if (h.flex && h.fields & 1) {
    r.pos = h.start + h.flex;
    angle = r.f32();
  }
  return { rect, angle };
}

interface ShapeRecord {
  text: RichText | null;
  imageId: number | null;
  path: string | null;
  fill: RGBA | null;
}

export function parseShapeRecord(r: Reader): ShapeRecord {
  const h = header(r);
  let text: RichText | null = null;
  let imageId: number | null = null;
  let path: string | null = null;
  let fill: RGBA | null = null;
  try {
    r.u32(); // shape type
    r.skip(32); // original rect
    r.f32(); // original angle
    const pathSize = r.u32();
    if (pathSize > 0) path = parsePath(r.sub(pathSize));
  } catch {
    path = null;
  }
  if (!h.flex) return { text, imageId, path, fill };
  r.pos = h.start + h.flex;
  if (h.fields & (1 << 0)) text = parseTextCommon(r.sub(r.u32()));
  if (h.fields & (1 << 1)) r.u8();
  if (h.fields & (1 << 2)) r.u32();
  if (h.fields & (1 << 3)) r.u32();
  if (h.fields & (1 << 4)) r.u32();
  if (h.fields & (1 << 5)) {
    r.u32(); // effect size
    const effect = r.u8();
    if (effect === 2) {
      r.u8(); // image type
      const id = r.i32();
      if (id >= 0) imageId = id;
    } else if (effect === 1) {
      r.bitfield();
      const c = argb(r.u32());
      if (c[3] > 0) fill = c;
    }
  }
  return { text, imageId, path, fill };
}

/**
 * The image's own record: optional display extras. Its first field group may carry the
 * crop box (four int32, source-bitmap pixels) set when a picture is cropped in the app.
 * Only read when no unknown field precedes it.
 */
export function parseImageCrop(r: Reader): Rect | null {
  try {
    const h = header(r);
    const group1 = h.fields & 0xff;
    if (!h.flex || !(group1 & 0x02) || group1 & 0x01) return null;
    r.pos = h.start + h.flex;
    const x0 = r.i32(), y0 = r.i32(), x1 = r.i32(), y1 = r.i32();
    if (x0 < 0 || y0 < 0 || x1 - x0 < 1 || y1 - y0 < 1) return null;
    return { x0, y0, x1, y1 };
  } catch {
    return null;
  }
}

/** Shape-base record: the outline colour and width of a shape. */
export function parseLineStyle(r: Reader): { color: RGBA | null; width: number; styled: boolean } {
  const h = header(r);
  let color: RGBA | null = null;
  let width = 0;
  const styled = (h.fields & (1 << 3)) !== 0;
  if (!h.flex || h.fields & 3) return { color, width, styled };
  r.pos = h.start + h.flex;
  if (h.fields & (1 << 2)) {
    const e = r.sub(r.u32());
    e.bitfield();
    e.u8(); // colour type
    const b = e.take(4); // BGRA
    if (b[3] > 0) color = [b[2], b[1], b[0], b[3]];
  }
  if (h.fields & (1 << 3)) {
    if (r.u32() === 12) width = r.f32();
  }
  return { color, width, styled };
}

/** A connector line: straight, or curved through up to two control points. */
function parseLineGeometry(r: Reader): string {
  const h = header(r);
  r.u8(); // connector type
  r.u8(); // start direction
  const cps: string[] = [];
  const f = (v: number) => (Math.round(v * 100) / 100).toString();
  for (let n = r.u8(), i = 0; i < n; i++) cps.push(`${f(r.f64())} ${f(r.f64())}`);
  const a = `${f(r.f64())} ${f(r.f64())}`;
  const b = `${f(r.f64())} ${f(r.f64())}`;
  if (h.flex && h.fields & (1 << 3)) {
    try {
      r.pos = h.start + h.flex;
      if (h.fields & 1) r.u32();
      if (h.fields & 2) r.u32();
      if (h.fields & 4) r.u32();
      return parsePath(r);
    } catch {
      // fall back to the end points
    }
  }
  if (cps.length === 1) return `M${a}Q${cps[0]} ${b}`;
  if (cps.length >= 2) return `M${a}C${cps[0]} ${cps[1]} ${b}`;
  return `M${a}L${b}`;
}

/** An android.graphics.Path-style segment list as SVG path data. */
function parsePath(r: Reader): string {
  const n = r.u32();
  const f = (v: number) => (Math.round(v * 100) / 100).toString();
  const pt = () => `${f(r.f64())} ${f(r.f64())}`;
  let d = "";
  for (let i = 0; i < n; i++) {
    const seg = r.u8();
    if (seg === 1) d += `M${pt()}`;
    else if (seg === 2) d += `L${pt()}`;
    else if (seg === 3) d += `Q${pt()} ${pt()}`;
    else if (seg === 4) d += `C${pt()} ${pt()} ${pt()}`;
    else if (seg === 5) {
      const x0 = r.f64(), y0 = r.f64(), x1 = r.f64(), y1 = r.f64();
      const start = r.f64(), sweep = r.f64();
      d += arc(x0, y0, x1, y1, start, sweep, d === "" ? "M" : "L");
    } else if (seg === 6) d += "Z";
    else if (seg === 7) {
      const x0 = r.f64(), y0 = r.f64(), x1 = r.f64(), y1 = r.f64();
      d += arc(x0, y0, x1, y1, 0, 180, "M") + arc(x0, y0, x1, y1, 180, 180, "L") + "Z";
    } else throw new FormatError(`path segment ${seg}`);
  }
  return d;
}

function arc(x0: number, y0: number, x1: number, y1: number, startDeg: number, sweepDeg: number, lead: string) {
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, rx = Math.abs(x1 - x0) / 2, ry = Math.abs(y1 - y0) / 2;
  const at = (deg: number) => {
    const a = (deg * Math.PI) / 180;
    return `${(cx + rx * Math.cos(a)).toFixed(2)} ${(cy + ry * Math.sin(a)).toFixed(2)}`;
  };
  // Split into <=90° pieces so large sweeps never degenerate.
  const steps = Math.max(1, Math.ceil(Math.abs(sweepDeg) / 90));
  let d = `${lead}${at(startDeg)}`;
  for (let k = 1; k <= steps; k++) {
    d += `A${rx.toFixed(2)} ${ry.toFixed(2)} 0 0 ${sweepDeg > 0 ? 1 : 0} ${at(startDeg + (sweepDeg * k) / steps)}`;
  }
  return d;
}

function parseTextCommon(r: Reader): RichText {
  const text = r.str32();
  const spans: Span[] = [];
  for (let n = r.u32(), i = 0; i < n; i++) {
    const size = r.u16();
    if (size < 16) throw new FormatError(`span of ${size} bytes`);
    const type = r.u32();
    const start = r.u32();
    const end = r.u32();
    r.u32(); // interval type
    spans.push({ type, start, end, extra: r.take(size - 16) });
  }
  const paragraphs: Paragraph[] = [];
  for (let n = r.u32(), i = 0; i < n; i++) {
    const size = r.u16();
    if (size < 12) throw new FormatError(`paragraph of ${size} bytes`);
    const type = r.u32();
    const start = r.u32();
    const end = r.u32();
    paragraphs.push({ type, start, end, extra: r.take(size - 12) });
  }
  const margins: [number, number, number, number] = [r.f32(), r.f32(), r.f32(), r.f32()];
  r.u8(); // gravity
  const sections: [number, number][] = [];
  for (let n = r.u16(), i = 0; i < n; i++) sections.push([r.u32(), r.u32()]);

  // Objects embedded in the text flow (images pasted into typed notes).
  const inline: InlineObject[] = [];
  if (r.left >= 8) {
    const flags = r.u32();
    r.u32();
    if (flags & 1) {
      const n = r.u32();
      for (let i = 0; i < n; i++) {
        const o = r.sub(r.u32());
        const objSize = o.u32();
        const objType = o.u32();
        const objBytes = o.sub(objSize);
        const index = o.u32();
        try {
          const obj = decodeObject(objType, objBytes, new Map());
          if (obj) inline.push({ index, object: obj });
        } catch {
          // An inline object we cannot read is left out; the text around it still renders.
        }
      }
    }
  }
  return { text, spans, paragraphs, margins, sections, inline };
}

// ---------------------------------------------------------------- strokes

function fixedPoint(v: number) {
  // sign | 10-bit integer | 5-bit fraction
  const a = ((v & 0x7fff) >> 5) + (v & 0x1f) / 32;
  return v & 0x8000 ? -a : a;
}

function smallDelta(v: number) {
  // sign | 3-bit integer | 12-bit fraction
  const a = ((v & 0x7fff) >> 12) + (v & 0xfff) / 4096;
  return v & 0x8000 ? -a : a;
}

function parseStroke(r: Reader, strings: Map<number, string>): Stroke | null {
  const h = header(r);
  const compressed = (h.props & 1) !== 0;
  const tilt = (h.props & 4) !== 0;
  const fixedWidth = (h.props & (1 << 4)) !== 0;
  const n = r.u16();
  if (n === 0) return null;
  const points = new Float64Array(n * 2);
  const pressures = new Float32Array(n);

  if (compressed) {
    let x = r.f64();
    let y = r.f64();
    points[0] = x;
    points[1] = y;
    const deltas = r.take(4 * (n - 1));
    const dv = new DataView(deltas.buffer, deltas.byteOffset, deltas.byteLength);
    for (let i = 1; i < n; i++) {
      x += fixedPoint(dv.getUint16(4 * (i - 1), true));
      y += fixedPoint(dv.getUint16(4 * (i - 1) + 2, true));
      points[2 * i] = x;
      points[2 * i + 1] = y;
    }
    let p = r.f32();
    pressures[0] = p;
    for (let i = 1; i < n; i++) {
      p += smallDelta(r.u16());
      pressures[i] = p;
    }
    r.u32();
    r.skip(2 * (n - 1)); // timestamps
    if (tilt) r.skip(2 * (4 + 2 * (n - 1)));
  } else {
    for (let i = 0; i < 2 * n; i++) points[i] = r.f64();
    for (let i = 0; i < n; i++) pressures[i] = r.f32();
    r.skip(4 * n); // timestamps
    if (tilt) r.skip(8 * n);
  }
  r.u16(); // tool type

  let color: RGBA = [0, 0, 0, 255];
  let size = 2;
  let pen = "";
  const f = h.fields;
  if (h.flex) {
    r.pos = h.start + h.flex;
    try {
      if (f & (1 << 1)) r.u32(); // advanced setting id
      if (f & (1 << 2)) {
        const b = r.take(4); // BGRA
        color = [b[2], b[1], b[0], b[3]];
      }
      if (f & (1 << 3)) size = r.f32();
      if (f & (1 << 4)) r.u32();
      if (!(f & (1 << 5))) {
        if (f & (1 << 7)) pen = strings.get(r.u32()) ?? "";
      }
    } catch {
      // Keep what was read; style fields past this point are cosmetic.
    }
  }
  return { kind: "stroke", points, pressures, color, size, pen, fixedWidth };
}
