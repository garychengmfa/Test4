# PDF First Word Extractor

A browser-based app that accepts PDFs, multiple PDFs, and ZIP files containing PDFs, then exports the first selectable word from each PDF to an Excel workbook.

## What it does

- Reads PDF files directly in the browser.
- Expands ZIP files in the browser and processes every `.pdf` inside.
- Exports an `.xlsx` file with the PDF name, first word, source, path, status, and details.
- Keeps files local to the browser. There is no backend upload flow.
- Includes local browser assets for PDF reading, ZIP reading, and icons, so deployed pages do not depend on public CDNs.

## Run locally

```bash
npm start
```

Open `http://localhost:4173`.

## Deploy to Vercel

1. Push this folder to a GitHub repository.
2. Import the repository in Vercel.
3. Use the default project settings. The included `vercel.json` runs the static verification build and serves the app from the repository root.

## Notes

PDFs with embedded selectable text work best. Image-only or scanned PDFs may return `No selectable text found` unless OCR is added later.

## Included browser libraries

- PDF.js 5.6.205, Apache-2.0
- JSZip 3.10.1, MIT or GPL-3.0-or-later
- Lucide 1.8.0, ISC
