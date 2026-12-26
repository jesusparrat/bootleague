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

  it("invariantes Ola 9.1: fullscreen-exit oculto con controles, iOS PWA, móvil 16px y sticky 61px", () => {
    const manifest = readFileSync(resolve(webRoot, "public/manifest.webmanifest"), "utf8");
    assert.match(stylesCss, /\.frame\[data-controls-visible="false"\]\s+\.fullscreen-exit\s*\{[\s\S]*?opacity:\s*0;[\s\S]*?pointer-events:\s*none;/);
    assert.match(stylesCss, /\.frame\[data-controls-visible="false"\]\s+\.fullscreen-exit:focus-visible/);
    assert.match(stylesCss, /:-webkit-full-screen/);
    assert.match(stylesCss, /@media \(max-width: 960px\)\s*\{[\s\S]*?font-size:\s*16px;/);
    assert.match(stylesCss, /top:\s*calc\(61px \+ env\(safe-area-inset-top, 0px\)\);/);
    assert.match(stylesCss, /overflow-y:\s*visible;/);
    assert.match(stylesCss, /overscroll-behavior:\s*contain;/);
    assert.match(indexHtml, /name="apple-mobile-web-app-status-bar-style"/);
    assert.match(indexHtml, /name="apple-mobile-web-app-title"/);
    assert.match(manifest, /"background_color":\s*"#061310"/);
    assert.match(manifest, /"theme_color":\s*"#061310"/);
  });
});
