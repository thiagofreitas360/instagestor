import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import manifest from "../../extension/manifest.json";

describe("extensão Downloader", () => {
  it("autoriza o painel e usa curingas válidos para os arquivos do Instagram", () => {
    const panel = "https://redegestor.thautomacoes.shop/*";
    expect(manifest.host_permissions).toContain(panel);
    expect(manifest.externally_connectable.matches).toContain(panel);
    expect(manifest.content_scripts.find((script) => script.js.includes("panel_relay.js"))?.matches).toContain(panel);
    expect(manifest.host_permissions).toContain("https://*.cdninstagram.com/*");
    expect(manifest.host_permissions).toContain("https://*.fbcdn.net/*");
    for (const pattern of manifest.host_permissions) {
      expect(new URL(pattern).hostname).toMatch(/^(\*\.)?[^*]+$/);
    }
  });

  it("distribui no ZIP os mesmos arquivos da extensão", async () => {
    const zip = await JSZip.loadAsync(readFileSync("public/downloads/instagestor-downloader.zip"));
    const files = readdirSync("extension", { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());
    expect(Object.values(zip.files).filter((entry) => !entry.dir)).toHaveLength(files.length);
    for (const file of files) {
      const path = join(file.parentPath, file.name);
      const name = path.replace(/\\/g, "/").replace(/^extension\//, "");
      expect(await zip.file(name)?.async("nodebuffer"), name).toEqual(readFileSync(path));
    }
  });
});
