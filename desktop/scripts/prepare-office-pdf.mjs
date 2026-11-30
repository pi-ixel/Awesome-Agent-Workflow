import { cpSync, mkdirSync } from "node:fs";
const source = new URL("../node_modules/pdfjs-dist/", import.meta.url);
const output = new URL("../public/office-pdf/", import.meta.url);
mkdirSync(output, { recursive: true });
for (const name of ["cmaps", "standard_fonts", "wasm", "iccs", "LICENSE"]) {
  cpSync(new URL(name, source), new URL(name, output), { recursive: true });
}
