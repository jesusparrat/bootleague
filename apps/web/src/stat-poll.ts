import type { PlayerPhase } from "./player.ts";

export const STAT_POLL_FAST_MS = 2_000;
export const STAT_POLL_SLOW_MS = 7_000;
export const STAT_POLLS_UNTIL_SLOW = 3;

/** Intervalo entre consultas a `/stat` según fase y estabilidad reciente. */
export function statPollIntervalMs(phase: PlayerPhase, stablePolls: number): number {
  if (phase === "playing" && stablePolls >= STAT_POLLS_UNTIL_SLOW) {
    return STAT_POLL_SLOW_MS;
  }
  return STAT_POLL_FAST_MS;
}

/** Convierte un `statError` desconocido o ausente en `undefined` (lectura tolerante). */
export function readStatError(value: unknown): "no_stat_url" | "timeout" | "http_error" | "engine_error" | undefined {
  return value === "no_stat_url" || value === "timeout" || value === "http_error" || value === "engine_error"
    ? value
    : undefined;
}
