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