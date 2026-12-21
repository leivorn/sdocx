// Node 22+. Run from the built repository with the two synthetic downloads:
// node examples/smoke-test.mjs ./hike-plan.sdocx ./two-notes.zip
// https://unstuckfile.com/samples/hike-plan.sdocx
// https://unstuckfile.com/samples/two-notes.zip
//
// This checks the parsed structure, not visual fidelity or Galaxy import.
// It reads local files only. No note text, user paths or media are printed.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { unzipSync } from "fflate";
import { PDFDocument } from "pdf-lib";
import { imageSize, parseSdocx, plainText } from "samsung-notes";

const first = { strokes: 30, textBoxes: 8, images: 1, cropped: 0, pdfBackgrounds: 0 };
const route = { strokes: 8, textBoxes: 1, images: 1, cropped: 1, pdfBackgrounds: 1 };
const hike = { pages: [first, route], textChars: 229 };
const trail = { pages: [route], textChars: 49 };

async function check(label, bytes, expected) {
  const note = parseSdocx(bytes);
  const text = plainText(note);
  assert.equal(note.warnings.length, 0, "Unexpected parser warnings");
  assert.equal(text.length, expected.textChars, "Unexpected plain text length");
  assert.ok(text.includes("Ask the ranger about wind on the ridge"), "Missing typed annotation");
  assert.equal(note.media.size, 2, "Expected two media entries");

  const pages = note.pages.map(page => {
    const objects = kind => page.objects.filter(o => o.kind === kind);
    const images = objects("image");
    for (const image of images) {
      const media = note.media.get(image.mediaId);
      assert.ok(media, "Missing image");
      assert.deepEqual(imageSize(media.bytes), { w: 480, h: 300 }, "Unexpected image dimensions");
    }
    return {
      strokes: objects("stroke").length,
      textBoxes: objects("text").length,
      images: images.length,
      cropped: images.filter(image => image.crop != null).length,
      pdfBackgrounds: page.pdfs.length,
    };
  });
  assert.deepEqual(pages, expected.pages, "Unexpected page objects or PDF backgrounds");

  // A background references a page of an embedded PDF. Check the target too.
  const pdfIndex = note.pages.findIndex(page => page.pdfs.length > 0);
  const background = note.pages[pdfIndex].pdfs[0];
  const media = note.media.get(background.mediaId);
  assert.ok(media, "Missing embedded PDF");
  const pdf = await PDFDocument.load(media.bytes);
  assert.equal(pdf.getPageCount(), 1, "Expected a one-page embedded PDF");
  assert.equal(background.pageIndex, 0, "Invalid PDF page reference");

  const sum = key => pages.reduce((n, page) => n + page[key], 0);
  return {
    sample: label, pages: pages.length, strokes: sum("strokes"), textBoxes: sum("textBoxes"),
    textChars: text.length, images: sum("images"), cropped: sum("cropped"),
    media: note.media.size, pdfOnPage: pdfIndex + 1, pdfPages: pdf.getPageCount(),
    warnings: note.warnings.length,
  };
}

const [singlePath, zipPath] = process.argv.slice(2);
if (process.argv.length !== 4) {
  console.error("Usage: node examples/smoke-test.mjs <hike-plan.sdocx> <two-notes.zip>");
  process.exitCode = 2;
} else {
  try {
    // The public parser handles individual SDOCX files. fflate opens the outer ZIP.
    const entries = unzipSync(readFileSync(zipPath), { filter: entry => /\.sdocx$/i.test(entry.name) });
    const samples = [["Hikes/Plan.sdocx", hike], ["Maps/Trail.sdocx", trail]];
    assert.equal(Object.keys(entries).length, samples.length, "Expected two notes in the ZIP");
    const results = [await check("hike-plan.sdocx", readFileSync(singlePath), hike)];
    for (const [name, expected] of samples) {
      assert.ok(entries[name], "Missing sample entry: " + name);
      results.push(await check(name, entries[name], expected));
    }
    console.table(results);
  } catch (error) {
    console.error(error instanceof assert.AssertionError ? error.message.split("\n")[0]
      : "Could not read the public fixtures. Check the downloads and the two local paths.");
    process.exitCode = 1;
  }
}
