# samsung-notes

Read Samsung Notes .sdocx files: pages, handwriting, typed text, images and shapes — and render them to SVG, canvas or a vector PDF.

**Try it in the browser:** [unstuckfile.com/samsung-notes-viewer](https://unstuckfile.com/samsung-notes-viewer) — the same code, running on your device, nothing uploaded.

## Install

```sh
npm install samsung-notes
```

## Usage

```ts
import { parseSdocx, buildScenes, sceneToSvg, scenesToPdf, plainText } from "samsung-notes";

const note = parseSdocx(new Uint8Array(await file.arrayBuffer()));
console.log(note.title, note.pages.length, plainText(note));

// Layout needs a text measurer (a canvas 2D context in the browser):
const ctx = document.createElement("canvas").getContext("2d")!;
const scenes = buildScenes(note, (text, font) => ((ctx.font = font), ctx.measureText(text).width));

const svg = sceneToSvg(scenes[0], (mediaId) => null /* or a URL for note.media.get(mediaId) */);
const pdfBytes = await scenesToPdf(note, scenes, note.title || "note");
```

## What it handles

- Handwriting, highlighter and shapes are written to the PDF as vector paths; typed text is drawn as a high-resolution raster layer (it is not selectable).
- Text layout follows Samsung Notes' own scaling (page width / 360) and uses Roboto when available.
- Not rendered: special pen textures (drawn as a pressure pen), imported-PDF backgrounds, voice recordings and web cards.

## Credits

The format knowledge builds on the open research of [sdocx2pdf](https://github.com/squ1dd13/sdocx2pdf), [Dietrich](https://github.com/Downhillghost/Dietrich) and [samsung-notes-format](https://github.com/bxff/samsung-notes-format) (all MIT).

## Licence

MIT © 2026 Unstuck (https://unstuckfile.com)
