import { THEME_KEY } from "./constants.ts";
import { dom } from "./dom.ts";

export function applyStoredTheme(): void {
  const storedTheme = localStorage.getItem(THEME_KEY);
  if (storedTheme === "light" || storedTheme === "dark") document.documentElement.dataset.theme = storedTheme;
  syncThemeButton();
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", syncThemeButton);
}

export function toggleStoredTheme(): void {
  const next = resolvedTheme() === "dark" ? "light" : "dark";
  localStorage.setItem(THEME_KEY, next);
  document.documentElement.dataset.theme = next;
  syncThemeButton();
}

export function resolvedTheme(): "light" | "dark" {
  const explicit = document.documentElement.dataset.theme;
  if (explicit === "light" || explicit === "dark") return explicit;
  return matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

export function syncThemeButton(): void {
  const dark = resolvedTheme() === "dark";
  dom.themeButton.textContent = dark ? "Pasar a claro" : "Pasar a oscuro";
  if (dom.themeColor) dom.themeColor.content = dark ? "#0E0F11" : "#F4F4F2";
}