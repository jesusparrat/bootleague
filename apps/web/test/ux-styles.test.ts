import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it } from "node:test";

describe("invariantes UX 8B-2", () => {
  const webRoot = resolve(import.meta.dirname, "..");
  const indexHtml = readFileSync(resolve(webRoot, "index.html"), "utf8");
  const stylesCss = readFileSync(resolve(webRoot, "src/styles.css"), "utf8");
  const mainTs = readFileSync(resolve(webRoot, "src/main.ts"), "utf8");

  it("activa viewport-fit=cover, reserva #devices-panel-slot y mantiene un único botón #fullscreen", () => {
    assert.match(indexHtml, /viewport-fit=cover/);
    assert.match(indexHtml, /id="devices-panel-slot"/);
    const fullscreenMatches = indexHtml.match(/id="fullscreen"/g) ?? [];
    assert.equal(fullscreenMatches.length, 1);
  });

  it("elimina la carga de Doto sin uso en main.ts", () => {
    assert.doesNotMatch(mainTs, /@fontsource-variable\/doto/);
  });

  it("aplica sticky en .stage solo en móvil portrait con dvh y lo desactiva en landscape", () => {
    assert.match(stylesCss, /@media \(max-width: 960px\) and \(orientation: portrait\)\s*\{[\s\S]*?\.stage\s*\{[\s\S]*?position:\s*sticky;[\s\S]*?dvh/);
    assert.match(stylesCss, /@media \(max-width: 960px\) and \(orientation: landscape\)\s*\{[\s\S]*?position:\s*static;/);
    assert.match(stylesCss, /env\(safe-area-inset-top/);
    assert.match(stylesCss, /env\(safe-area-inset-bottom/);
    assert.match(stylesCss, /html\.modal-open/);
  });
});
