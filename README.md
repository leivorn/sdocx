# samsung-notes

Read Samsung Notes .sdocx files: pages, handwriting, typed text, images and shapes — and render them to SVG, canvas or a vector PDF.

**Try it in the browser:** [unstuckfile.com/samsung-notes-viewer](https://unstuckfile.com/samsung-notes-viewer) — the same code, running on your device, nothing uploaded.

## Check the rendering with a known file

[Open the two-page hiking note](https://unstuckfile.com/samsung-notes-viewer?sample&utm_source=github&utm_medium=referral&utm_campaign=sdocx) or [inspect the page layers](https://leivorn.github.io/sdocx/). These examples were generated for the open-source reader. They contain no personal notes and have not been round-tripped through a Galaxy device.

| Input | Expected result in samsung-notes 0.2.0 |
| --- | --- |
| [hike-plan.sdocx](https://unstuckfile.com/samples/hike-plan.sdocx) | 2 pages, 38 strokes, 9 text boxes. Page 2 has a PDF background and a cropped image. |
| [two-notes.zip](https://unstuckfile.com/samples/two-notes.zip) | Two folders, one note in each. The first is the same two-page plan. The second is the one-page route card. |

To reproduce the counts, download both files to the root of a checkout of [this repository](https://github.com/leivorn/sdocx). On Node.js 22 or later, run:

```sh
npm install
npm run build
node examples/smoke-test.mjs hike-plan.sdocx two-notes.zip
```

The [check](https://github.com/leivorn/sdocx/blob/main/examples/smoke-test.mjs) reads these two fixtures locally. It unpacks the outer ZIP before passing each SDOCX to the parser. Matching object counts do not guarantee identical layout. To check placement, [preview the two-note archive](https://unstuckfile.com/batch-convert-samsung-notes?sample&utm_source=github&utm_medium=referral&utm_campaign=sdocx_batch) and look for the ink over the route card. The web app handles the batch workflow separately from this package. For bug reports, use synthetic reproductions and keep personal notes private.

## Install

```sh
npm install samsung-notes
```

## Usage

```ts
import { parseSdocx, buildScenes, sceneToSvg, scenesToPdf, loadNoteFonts, plainText } from "samsung-notes";

const note = parseSdocx(new Uint8Array(await file.arrayBuffer()));
console.log(note.title, note.pages.length, plainText(note));

// Layout needs a text measurer (a canvas 2D context in the browser):
const ctx = document.createElement("canvas").getContext("2d")!;
const scenes = buildScenes(note, (text, font) => ((ctx.font = font), ctx.measureText(text).width));

const svg = sceneToSvg(scenes[0], (mediaId) => null /* or a URL for note.media.get(mediaId) */);
// Roboto-Regular/Bold/Italic/BoldItalic.ttf served from a folder of yours give real,
// searchable text; without fonts the typed text goes in as a bitmap layer.
const fonts = await loadNoteFonts("/fonts/roboto/");
const { bytes: pdfBytes } = await scenesToPdf(note, scenes, note.title || "note", { fonts });
```

## What it handles

- Handwriting, highlighter and shapes are written to the PDF as vector paths. With the Roboto fonts passed in, typed text is real, selectable and searchable text; runs Roboto doesn't cover (CJK, emoji) — and all text when no fonts are given — go in as a high-resolution bitmap layer.
- Imported PDFs (notes written on top of a PDF) are copied into the output PDF as vector pages. On screen and in canvas renders they are drawn with pdf.js, which runs in the browser only and is loaded on demand: copy pdfjs-dist's cmaps/ and wasm/ folders to your site and point setPdfjsAssets at them (default /pdfjs/).
- Image crop boxes are honoured. Text layout follows Samsung Notes' own scaling (page width / 360).
- Not rendered: special pen textures (drawn as a pressure pen), tables, voice recordings and web cards.

## Credits

The format knowledge builds on the open research of [sdocx2pdf](https://github.com/squ1dd13/sdocx2pdf), [Dietrich](https://github.com/Downhillghost/Dietrich) and [samsung-notes-format](https://github.com/bxff/samsung-notes-format) (all MIT).

## Licence

MIT © 2026 Unstuck (https://unstuckfile.com)
