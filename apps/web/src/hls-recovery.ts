export const HLS_ERROR_NETWORK = "networkError";
export const HLS_ERROR_MEDIA = "mediaError";

export const MAX_NETWORK_RETRIES = 3;
export const MAX_MEDIA_RETRIES = 2;
export const MIN_MEDIA_RECOVER_GAP_MS = 2_000;
export const STABLE_PLAYBACK_RESET_MS = 60_000;

export type HlsRecoveryCounters = {
  networkRetries: number;
  mediaRetries: number;
  lastMediaRecoverAt: number;
  stableSince: number | null;
};

export function createHlsRecoveryCounters(): HlsRecoveryCounters {
  return { networkRetries: 0, mediaRetries: 0, lastMediaRecoverAt: 0, stableSince: null };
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
  | { action: "fatal" };

export function decideHlsFatalError(
  data: { type: string; fatal: boolean },
  counters: HlsRecoveryCounters,
  now: number,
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