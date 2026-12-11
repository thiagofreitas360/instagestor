// Empacota a pasta extension/ em public/downloads/instagestor-downloader.zip.
// O teste tests/unit/downloader-extension.test.ts exige que o ZIP contenha
// exatamente os mesmos arquivos da pasta, byte a byte. Rode após mexer na
// extensão: `node scripts/pack-extension.mjs`.
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import JSZip from "jszip";

const SRC = "extension";
const OUT = "public/downloads/instagestor-downloader.zip";

const zip = new JSZip();
for (const entry of readdirSync(SRC, { recursive: true, withFileTypes: true })) {
  if (!entry.isFile()) continue;
  const path = join(entry.parentPath, entry.name);
  const name = path.replace(/\\/g, "/").replace(new RegExp(`^${SRC}/`), "");
  zip.file(name, readFileSync(path));
}
writeFileSync(OUT, await zip.generateAsync({ type: "nodebuffer" }));
console.log(`ok: ${OUT}`);
