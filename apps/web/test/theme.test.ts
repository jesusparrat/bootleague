import assert from "node:assert/strict";
import { describe, it } from "node:test";

// dom.ts ejecuta must(...) al cargarse; preparamos un mínimo document/localStorage para importar theme.ts.
const store = new Map<string, string>();
const htmlEl = { dataset: {} as Record<string, string> };
const themeButton = { textContent: "" };
const themeMeta = { content: "" };

Object.defineProperty(globalThis, "localStorage", {
  value: {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  },
  configurable: true,
});

Object.defineProperty(globalThis, "document", {
  value: {
    documentElement: htmlEl,
    querySelector: (selector: string) => {
      if (selector === "#theme") return themeButton;
      if (selector === 'meta[name="theme-color"]') return themeMeta;
      return {};
    },
  },
  configurable: true,
});

const {
  applyPalette,
  applyStoredTheme,
  DARK_BG,
  LIGHT_BG,
  normalizePalette,
  normalizeTheme,
  resolvedPalette,
  resolvedTheme,
  THEME_PALETTES,
  themeColor,
  themeLabel,
  toggleStoredTheme,
} = await import("../src/theme.ts");

describe("tema oscuro por defecto", () => {
  it("normaliza valores vacíos o desconocidos a dark", () => {
    assert.equal(normalizeTheme(null), "dark");
    assert.equal(normalizeTheme(undefined), "dark");
    assert.equal(normalizeTheme(""), "dark");
    assert.equal(normalizeTheme("sepia"), "dark");
    assert.equal(normalizeTheme("light"), "light");
    assert.equal(normalizeTheme("dark"), "dark");
  });

  it("expone etiqueta y theme-color coherentes", () => {
    assert.equal(themeLabel("dark"), "Pasar a claro");
    assert.equal(themeLabel("light"), "Pasar a oscuro");
    assert.equal(themeColor("dark"), DARK_BG);
    assert.equal(themeColor("light"), LIGHT_BG);
  });

  it("applyStoredTheme arranca en oscuro si no hay preferencia guardada", () => {
    store.clear();
    htmlEl.dataset = {};
    applyStoredTheme();
    assert.equal(htmlEl.dataset.theme, "dark");
    assert.equal(htmlEl.dataset.palette, "noche-britanica");
    assert.equal(resolvedTheme(), "dark");
    assert.equal(themeButton.textContent, "Pasar a claro");
    assert.equal(themeMeta.content, DARK_BG);
  });

  it("toggleStoredTheme alterna a claro, persiste y vuelve al último oscuro elegido", () => {
    store.clear();
    htmlEl.dataset = {};
    applyStoredTheme();

    assert.equal(THEME_PALETTES.length, 6);
    assert.equal(normalizePalette("desconocido"), "noche-britanica");

    applyPalette("foco-estadio");
    assert.equal(resolvedPalette(), "foco-estadio");
    assert.equal(resolvedTheme(), "dark");
    assert.equal(themeMeta.content, "#0D0E10");

    toggleStoredTheme();
    assert.equal(htmlEl.dataset.theme, "light");
    assert.equal(htmlEl.dataset.palette, "dia-de-grada");
    assert.equal(store.get("bootleague.theme"), "light");
    assert.equal(store.get("bootleague.palette"), "dia-de-grada");
    assert.equal(themeButton.textContent, "Pasar a oscuro");
    assert.equal(themeMeta.content, LIGHT_BG);

    applyStoredTheme();
    assert.equal(resolvedTheme(), "light");
    assert.equal(resolvedPalette(), "dia-de-grada");

    toggleStoredTheme();
    assert.equal(htmlEl.dataset.theme, "dark");
    assert.equal(htmlEl.dataset.palette, "foco-estadio");
    assert.equal(store.get("bootleague.theme"), "dark");
    assert.equal(themeButton.textContent, "Pasar a claro");
    assert.equal(themeMeta.content, "#0D0E10");
  });
});
