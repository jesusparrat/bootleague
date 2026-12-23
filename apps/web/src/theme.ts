import { THEME_KEY } from "./constants.ts";
import { dom } from "./dom.ts";

export type Theme = "light" | "dark";

export const DARK_BG = "#0E0F11";
export const LIGHT_BG = "#F4F4F2";

export function normalizeTheme(stored: string | null | undefined): Theme {
  return stored === "light" || stored === "dark" ? stored : "dark";
}

export function themeLabel(theme: Theme): string {
  return theme === "dark" ? "Pasar a claro" : "Pasar a oscuro";
}

export function themeColor(theme: Theme): string {
  return theme === "dark" ? DARK_BG : LIGHT_BG;
}

export function applyStoredTheme(): void {
  const initial = normalizeTheme(localStorage.getItem(THEME_KEY));
  document.documentElement.dataset.theme = initial;
  syncThemeButton();
}

export function toggleStoredTheme(): void {
  const next: Theme = resolvedTheme() === "dark" ? "light" : "dark";
  localStorage.setItem(THEME_KEY, next);
  document.documentElement.dataset.theme = next;
  syncThemeButton();
}

export function resolvedTheme(): Theme {
  return normalizeTheme(document.documentElement.dataset.theme);
}

export function syncThemeButton(): void {
  const current = resolvedTheme();
  dom.themeButton.textContent = themeLabel(current);
  if (dom.themeColor) dom.themeColor.content = themeColor(current);
}