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

describe("tema oscuro por defecto y 6 paletas", () => {
  it("normaliza valores vacíos o desconocidos a dark", () => {
    assert.equal(normalizeTheme(null), "dark");
    assert.equal(normalizeTheme(undefined), "dark");
    assert.equal(normalizeTheme(""), "dark");
    assert.equal(normalizeTheme("sepia"), "dark");
    assert.equal(normalizeTheme("light"), "light");
    assert.equal(normalizeTheme("dark"), "dark");
  });

  it("define exactamente 3 temas oscuros y 3 temas claros", () => {
    assert.equal(THEME_PALETTES.length, 6);
    assert.equal(THEME_PALETTES.filter((p) => p.mode === "dark").length, 3);
    assert.equal(THEME_PALETTES.filter((p) => p.mode === "light").length, 3);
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

  it("migra limpiamente las paletas retiradas al leer localStorage", () => {
    assert.equal(normalizePalette("obsidiana"), "pizarra-nocturna");
    assert.equal(normalizePalette("pizarra-petrol"), "noche-britanica");
    assert.equal(normalizePalette("carbon-calido"), "pizarra-nocturna");
    assert.equal(normalizePalette("foco-estadio"), "oled-puro");
    assert.equal(normalizePalette("desconocido"), "noche-britanica");

    store.clear();
    htmlEl.dataset = {};
    store.set("bootleague.palette", "foco-estadio");
    applyStoredTheme();
    assert.equal(resolvedPalette(), "oled-puro");
    assert.equal(resolvedTheme(), "dark");
    assert.equal(store.get("bootleague.palette"), "oled-puro");
    assert.equal(themeMeta.content, "#000000");
  });

  it("toggleStoredTheme alterna a dia-de-grada, persiste y vuelve al último oscuro elegido", () => {
    store.clear();
    htmlEl.dataset = {};
    applyStoredTheme();

    applyPalette("pizarra-nocturna");
    assert.equal(resolvedPalette(), "pizarra-nocturna");
    assert.equal(resolvedTheme(), "dark");
    assert.equal(themeMeta.content, "#0A1220");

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
    assert.equal(htmlEl.dataset.palette, "pizarra-nocturna");
    assert.equal(store.get("bootleague.theme"), "dark");
    assert.equal(themeButton.textContent, "Pasar a claro");
    assert.equal(themeMeta.content, "#0A1220");
  });

  it("actualiza data-palette y meta theme-color para los 6 temas", () => {
    store.clear();
    htmlEl.dataset = {};
    for (const palette of THEME_PALETTES) {
      applyPalette(palette.id);
      assert.equal(htmlEl.dataset.palette, palette.id);
      assert.equal(htmlEl.dataset.theme, palette.mode);
      assert.equal(themeMeta.content, palette.bg);
      applyStoredTheme();
      assert.equal(htmlEl.dataset.palette, palette.id);
      assert.equal(themeMeta.content, palette.bg);
    }
  });
});
