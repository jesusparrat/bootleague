import { LAST_DARK_PALETTE_KEY, PALETTE_KEY, THEME_KEY } from "./constants.ts";

export type Theme = "light" | "dark";

export type PaletteId =
  | "noche-britanica"
  | "oled-puro"
  | "pizarra-nocturna"
  | "dia-de-grada"
  | "papel-deportivo"
  | "nube-fria";

export type ThemePalette = {
  id: PaletteId;
  label: string;
  mode: Theme;
  bg: string;
  glassBase: string;
  primary: string;
  secondary: string;
};

export const THEME_PALETTES: readonly ThemePalette[] = [
  {
    id: "noche-britanica",
    label: "Noche Británica",
    mode: "dark",
    bg: "#061310",
    glassBase: "#0B201B",
    primary: "#6FD3C1",
    secondary: "#FFD60A",
  },
  {
    id: "oled-puro",
    label: "OLED Puro",
    mode: "dark",
    bg: "#000000",
    glassBase: "#0A0C0E",
    primary: "#A3E635",
    secondary: "#22D3EE",
  },
  {
    id: "pizarra-nocturna",
    label: "Pizarra Nocturna",
    mode: "dark",
    bg: "#0A1220",
    glassBase: "#121E33",
    primary: "#F59E0B",
    secondary: "#FB923C",
  },
  {
    id: "dia-de-grada",
    label: "Día de Grada",
    mode: "light",
    bg: "#F1EFEA",
    glassBase: "#FAF8F4",
    primary: "#0E4D40",
    secondary: "#B45309",
  },
  {
    id: "papel-deportivo",
    label: "Papel Deportivo",
    mode: "light",
    bg: "#F4EDE1",
    glassBase: "#FBF6EE",
    primary: "#7F1D1D",
    secondary: "#9A3412",
  },
  {
    id: "nube-fria",
    label: "Nube Fría",
    mode: "light",
    bg: "#EAF0F6",
    glassBase: "#F4F8FC",
    primary: "#1D4ED8",
    secondary: "#0369A1",
  },
];

export const DEFAULT_DARK_PALETTE: PaletteId = "noche-britanica";
export const LIGHT_PALETTE: PaletteId = "dia-de-grada";
export const DARK_BG = "#061310";
export const LIGHT_BG = "#F1EFEA";

const RETIRED_PALETTE_MIGRATION: Readonly<Record<string, PaletteId>> = {
  obsidiana: "pizarra-nocturna",
  "pizarra-petrol": "noche-britanica",
  "carbon-calido": "pizarra-nocturna",
  "foco-estadio": "oled-puro",
};

const PALETTE_MAP = new Map<string, ThemePalette>(
  THEME_PALETTES.map((item) => [item.id, item]),
);

export function normalizeTheme(stored: string | null | undefined): Theme {
  return stored === "light" || stored === "dark" ? stored : "dark";
}

export function normalizePalette(stored: string | null | undefined): PaletteId {
  if (stored && PALETTE_MAP.has(stored)) {
    return stored as PaletteId;
  }
  if (stored && stored in RETIRED_PALETTE_MIGRATION) {
    return RETIRED_PALETTE_MIGRATION[stored]!;
  }
  return DEFAULT_DARK_PALETTE;
}

export function paletteById(id: PaletteId): ThemePalette {
  return PALETTE_MAP.get(id) ?? THEME_PALETTES[0]!;
}

export function themeLabel(theme: Theme): string {
  return theme === "dark" ? "Pasar a claro" : "Pasar a oscuro";
}

export function themeColor(theme: Theme): string {
  return theme === "dark" ? DARK_BG : LIGHT_BG;
}

function lastDarkPalette(): PaletteId {
  const stored = localStorage.getItem(LAST_DARK_PALETTE_KEY);
  const candidate = normalizePalette(stored);
  return paletteById(candidate).mode === "dark" ? candidate : DEFAULT_DARK_PALETTE;
}

function commitPalette(id: PaletteId): void {
  const palette = paletteById(id);
  document.documentElement.dataset.palette = palette.id;
  document.documentElement.dataset.theme = palette.mode;
  localStorage.setItem(PALETTE_KEY, palette.id);
  localStorage.setItem(THEME_KEY, palette.mode);
  if (palette.mode === "dark") {
    localStorage.setItem(LAST_DARK_PALETTE_KEY, palette.id);
  }
  syncThemeButton();
  syncThemeSwatches();
}

export function applyStoredTheme(): void {
  const storedPalette = localStorage.getItem(PALETTE_KEY);
  if (storedPalette) {
    const resolved = normalizePalette(storedPalette);
    const palette = paletteById(resolved);
    document.documentElement.dataset.palette = palette.id;
    document.documentElement.dataset.theme = palette.mode;
    if (storedPalette !== palette.id) {
      localStorage.setItem(PALETTE_KEY, palette.id);
      localStorage.setItem(THEME_KEY, palette.mode);
    }
    if (palette.mode === "dark") {
      localStorage.setItem(LAST_DARK_PALETTE_KEY, palette.id);
    }
    syncThemeButton();
    syncThemeSwatches();
    return;
  }
  const initialTheme = normalizeTheme(localStorage.getItem(THEME_KEY));
  const initialPalette: PaletteId = initialTheme === "light" ? LIGHT_PALETTE : lastDarkPalette();
  document.documentElement.dataset.palette = initialPalette;
  document.documentElement.dataset.theme = initialTheme;
  syncThemeButton();
  syncThemeSwatches();
}

export function applyPalette(id: PaletteId): void {
  commitPalette(normalizePalette(id));
}

/** Alterna entre el último tema oscuro usado y el tema claro principal (`dia-de-grada`). */
export function toggleStoredTheme(): void {
  const nextPalette: PaletteId = resolvedTheme() === "dark" ? LIGHT_PALETTE : lastDarkPalette();
  commitPalette(nextPalette);
}

export function resolvedTheme(): Theme {
  return normalizeTheme(document.documentElement.dataset.theme);
}

export function resolvedPalette(): PaletteId {
  return normalizePalette(document.documentElement.dataset.palette);
}

export function syncThemeButton(): void {
  const current = resolvedTheme();
  const palette = paletteById(resolvedPalette());
  const themeButton = typeof document.querySelector === "function"
    ? document.querySelector<HTMLButtonElement>("#theme")
    : null;
  if (themeButton) {
    themeButton.textContent = themeLabel(current);
  }
  const themeColorMeta = typeof document.querySelector === "function"
    ? document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')
    : null;
  if (themeColorMeta) {
    themeColorMeta.content = palette.mode === current ? palette.bg : themeColor(current);
  }
}

export function renderThemeSwatches(): void {
  const container = document.querySelector<HTMLElement>("#theme-swatches");
  if (!container) return;
  container.replaceChildren();
  const current = resolvedPalette();
  for (const palette of THEME_PALETTES) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "theme-swatch";
    button.dataset.paletteId = palette.id;
    button.setAttribute("aria-pressed", palette.id === current ? "true" : "false");

    const chips = document.createElement("span");
    chips.className = "theme-swatch-chips";
    chips.setAttribute("aria-hidden", "true");
    for (const color of [palette.bg, palette.glassBase, palette.primary, palette.secondary]) {
      const chip = document.createElement("i");
      chip.style.backgroundColor = color;
      chips.append(chip);
    }

    const label = document.createElement("span");
    label.className = "theme-swatch-label";
    label.textContent = palette.label;

    const mode = document.createElement("span");
    mode.className = "theme-swatch-mode";
    mode.textContent = palette.mode === "light" ? "Claro" : "Oscuro";

    button.append(chips, label, mode);
    button.addEventListener("click", () => applyPalette(palette.id));
    container.append(button);
  }
}

export function syncThemeSwatches(): void {
  if (typeof document.querySelectorAll !== "function") return;
  const current = resolvedPalette();
  const buttons = document.querySelectorAll<HTMLButtonElement>("#theme-swatches .theme-swatch");
  for (const button of buttons) {
    button.setAttribute("aria-pressed", button.dataset.paletteId === current ? "true" : "false");
  }
}