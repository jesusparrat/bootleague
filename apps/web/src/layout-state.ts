import type { PlayerPhase } from "./player.ts";

export type PlayerLayoutMode = "idle" | "active";

/**
 * Determina si el escenario de reproducción debe mostrarse activo o colapsado.
 * Cualquier selección activa (incluyendo connecting, ready, playing, paused,
 * buffering, ended y error) o pantalla completa mantiene el escenario visible.
 */
export function resolvePlayerLayoutMode(input: {
  hasSelection: boolean;
  phase: PlayerPhase;
  isFullscreen?: boolean;
}): PlayerLayoutMode {
  if (input.isFullscreen) return "active";
  if (input.hasSelection && input.phase !== "idle") return "active";
  if (input.hasSelection) return "active";
  return "idle";
}

export function setElementInert(el: HTMLElement, inert: boolean): void {
  if ("inert" in el) {
    (el as HTMLElement & { inert: boolean }).inert = inert;
  }
  if (inert) {
    if (typeof el.setAttribute === "function") el.setAttribute("aria-hidden", "true");
  } else {
    if (typeof el.removeAttribute === "function") el.removeAttribute("aria-hidden");
  }
}
