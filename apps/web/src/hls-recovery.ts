export const HLS_ERROR_NETWORK = "networkError";
export const HLS_ERROR_MEDIA = "mediaError";

export const MAX_NETWORK_RETRIES = 3;
export const MAX_MEDIA_RETRIES = 2;
export const MIN_MEDIA_RECOVER_GAP_MS = 2_000;
export const STABLE_PLAYBACK_RESET_MS = 60_000;

/** Colchón mínimo (s) por delante de la reproducción para tratar un corte como micro-corte. */
export const MICRO_CUT_MIN_BUFFER_S = 3;
/** Presupuesto global de micro-cortes tolerados sin cambiar de fuente. */
export const MICRO_CUT_BUDGET = 4;
export const MICRO_CUT_WINDOW_MS = 60_000;

export type HlsRecoveryCounters = {
  networkRetries: number;
  mediaRetries: number;
  lastMediaRecoverAt: number;
  stableSince: number | null;
  microCuts: number[];
};

export function createHlsRecoveryCounters(): HlsRecoveryCounters {
  return { networkRetries: 0, mediaRetries: 0, lastMediaRecoverAt: 0, stableSince: null, microCuts: [] };
}

export function markHlsPlaying(counters: HlsRecoveryCounters, now: number): boolean {
  if (counters.stableSince === null) {
    counters.stableSince = now;
    return false;
  }
  if (
    (counters.networkRetries > 0 || counters.mediaRetries > 0)
    && now - counters.stableSince >= STABLE_PLAYBACK_RESET_MS
  ) {
    counters.networkRetries = 0;
    counters.mediaRetries = 0;
    counters.lastMediaRecoverAt = 0;
    counters.microCuts = [];
    counters.stableSince = now;
    return true;
  }
  return false;
}

export function networkBackoffMs(attempt: number): number {
  const step = Math.max(0, attempt - 1);
  return Math.min(1_000 * 2 ** step, 8_000);
}

export type FatalHlsErrorDecision =
  | { action: "retry-network"; delayMs: number }
  | { action: "retry-media" }
  | { action: "micro-cut"; delayMs: number }
  | { action: "fatal" };

export function decideHlsFatalError(
  data: { type: string; fatal: boolean },
  counters: HlsRecoveryCounters,
  now: number,
  bufferAheadSec = 0,
): FatalHlsErrorDecision {
  if (
    counters.stableSince !== null
    && now - counters.stableSince >= STABLE_PLAYBACK_RESET_MS
  ) {
    counters.networkRetries = 0;
    counters.mediaRetries = 0;
    counters.lastMediaRecoverAt = 0;
  }
  counters.stableSince = null;

  // Micro-corte con colchón: se reintenta la carga sin gastar reintentos ni cambiar de fuente,
  // dentro de un presupuesto global acotado en el tiempo.
  counters.microCuts = counters.microCuts.filter((at) => now - at < MICRO_CUT_WINDOW_MS);
  if (
    data.type === HLS_ERROR_NETWORK
    && bufferAheadSec >= MICRO_CUT_MIN_BUFFER_S
    && counters.microCuts.length < MICRO_CUT_BUDGET
  ) {
    counters.microCuts.push(now);
    return { action: "micro-cut", delayMs: networkBackoffMs(1) };
  }

  if (data.type === HLS_ERROR_NETWORK && counters.networkRetries < MAX_NETWORK_RETRIES) {
    counters.networkRetries += 1;
    return { action: "retry-network", delayMs: networkBackoffMs(counters.networkRetries) };
  }
  if (data.type === HLS_ERROR_MEDIA && counters.mediaRetries < MAX_MEDIA_RETRIES) {
    if (now - counters.lastMediaRecoverAt < MIN_MEDIA_RECOVER_GAP_MS) {
      return { action: "fatal" };
    }
    counters.mediaRetries += 1;
    counters.lastMediaRecoverAt = now;
    return { action: "retry-media" };
  }
  return { action: "fatal" };
}