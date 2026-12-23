import { recordIncident } from "./diagnostics.ts";

/** Congelación en directo, ya con imagen real en marcha. */
export const NATIVE_STALL_TIMEOUT_MS = 22_000;
/** Gracia de arranque P2P: tiempo máximo hasta el primer `playing`. */
export const NATIVE_STARTUP_GRACE_MS = 40_000;
export const NATIVE_WATCHDOG_TICK_MS = 3_000;

export type NativeWatchdogSnapshot = {
  lastTime: number;
  lastAdvanceAt: number;
  reloadUsed: boolean;
};

export function createNativeWatchdogSnapshot(currentTime: number, now: number): NativeWatchdogSnapshot {
  return { lastTime: currentTime, lastAdvanceAt: now, reloadUsed: false };
}

export type StallDecision = "ok" | "reload" | "fatal";

export function decideNativeStall(
  snapshot: NativeWatchdogSnapshot,
  currentTime: number,
  now: number,
  paused: boolean,
  ended: boolean,
): StallDecision {
  if (paused || ended) return "ok";
  if (currentTime > snapshot.lastTime + 0.05) {
    return "ok";
  }
  if (now - snapshot.lastAdvanceAt < NATIVE_STALL_TIMEOUT_MS) {
    return "ok";
  }
  if (!snapshot.reloadUsed) return "reload";
  return "fatal";
}

export function afterNativeReload(snapshot: NativeWatchdogSnapshot, now: number): NativeWatchdogSnapshot {
  return { ...snapshot, reloadUsed: true, lastAdvanceAt: now, lastTime: 0 };
}

export function afterNativeTimeAdvance(
  snapshot: NativeWatchdogSnapshot,
  currentTime: number,
  now: number,
): NativeWatchdogSnapshot {
  return { ...snapshot, lastTime: currentTime, lastAdvanceAt: now };
}

/** Reinicia contadores sin perder si ya se usó la recarga (al volver a primer plano). */
export function resetNativeWatchdog(
  snapshot: NativeWatchdogSnapshot,
  currentTime: number,
  now: number,
): NativeWatchdogSnapshot {
  return { ...snapshot, lastTime: currentTime, lastAdvanceAt: now };
}

export type StartupDecision = "wait" | "timeout";

/** Antes del primer `playing` solo cuenta la gracia de arranque, no la congelación en directo. */
export function decideNativeStartup(startedAt: number, now: number): StartupDecision {
  return now - startedAt >= NATIVE_STARTUP_GRACE_MS ? "timeout" : "wait";
}

/** Anota en el diagnóstico un tiempo agotado del HLS nativo (Safari). */
export function recordNativeTimeout(kind: "startup" | "stall" | "video_error"): void {
  const detail = kind === "startup"
    ? "HLS nativo: sin primer fotograma tras la gracia de arranque."
    : kind === "stall"
      ? "HLS nativo: imagen congelada tras la recarga."
      : "HLS nativo: error del elemento de vídeo tras la recarga.";
  recordIncident({ source: "native", detail });
}
