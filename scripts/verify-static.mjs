import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const requiredFiles = [
  "index.html",
  "styles.css",
  "src/app.js",
  "vendor/pdfjs/pdf.min.mjs",
  "vendor/pdfjs/pdf.worker.min.mjs",
  "vendor/jszip/jszip.min.js",
  "vendor/lucide/lucide.min.js",
];
const missingFiles = requiredFiles.filter((file) => !existsSync(path.join(root, file)));

if (missingFiles.length) {
  throw new Error(`Missing required static files: ${missingFiles.join(", ")}`);
}

const html = readFileSync(path.join(root, "index.html"), "utf8");
const app = readFileSync(path.join(root, "src/app.js"), "utf8");

for (const asset of ["./styles.css", "./src/app.js", "./vendor/jszip/jszip.min.js", "./vendor/lucide/lucide.min.js"]) {
  if (!html.includes(asset)) {
    throw new Error(`index.html does not reference ${asset}`);
  }
}

if (!app.includes("../vendor/pdfjs/pdf.min.mjs")) {
  throw new Error("src/app.js does not import the local PDF.js build");
}

if (!app.includes("JSZip")) {
  throw new Error("src/app.js does not reference JSZip");
}

console.log("Static app verification passed.");
