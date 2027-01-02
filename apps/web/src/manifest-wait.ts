import { getIncidentPlaybackRound, recordIncident } from "./diagnostics.ts";

export const MANIFEST_DEADLINE_MS = 28_000;

export type ManifestWaitFailureReason = "timeout" | "error";

export type ManifestWaitOptions = {
  deadlineMs?: number;
  retryMs?: number;
  maxAttempts?: number;
  onFailureReason?: (reason: ManifestWaitFailureReason) => void;
};

export function hasPlayableSegment(playlist: string): boolean {
  if (!playlist.includes("#EXTM3U")) return false;
  return playlist
    .split(/\r?\n/)
    .some((line) => {
      const trimmed = line.trim();
      return trimmed.length > 0 && !trimmed.startsWith("#");
    });
}

export function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Espera a que el manifiesto tenga un segmento. Tiene un deadline absoluto: un 503 lento
 * (o una petición colgada) no puede dejar el arranque en el aire más allá de ese tiempo.
 */
export async function waitForPlayableManifest(
  manifestUrl: string,
  token: string | null,
  signal: AbortSignal,
  options: ManifestWaitOptions = {},
): Promise<boolean> {
  const deadlineMs = options.deadlineMs ?? MANIFEST_DEADLINE_MS;
  const retryMs = options.retryMs ?? 1_000;
  const maxAttempts = options.maxAttempts ?? 30;
  const playbackRound = getIncidentPlaybackRound();

  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), deadlineMs);
  const onOuterAbort = () => deadline.abort();
  signal.addEventListener("abort", onOuterAbort, { once: true });
  if (signal.aborted) deadline.abort();
  const inner = deadline.signal;

  let lastStatus: number | undefined;
  let lastReason: string | undefined;
  const fail = (reason: ManifestWaitFailureReason = "timeout"): false => {
    if (!signal.aborted) {
      options.onFailureReason?.(reason);
      recordIncident({
        source: "manifest",
        status: lastStatus,
        upstreamReason: lastReason,
        detail: "El manifiesto no ha tenido segmentos a tiempo.",
        playbackRound,
      });
    }
    return false;
  };

  try {
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      if (inner.aborted) return fail();
      try {
        const headers = new Headers();
        if (token) headers.set("authorization", `Bearer ${token}`);
        const response = await fetch(manifestUrl, {
          headers,
          credentials: "same-origin",
          signal: inner,
        });
        lastStatus = response.status;
        lastReason = response.headers?.get?.("x-bootleague-upstream-reason") ?? lastReason;
        if (response.status === 200) {
          const text = await response.text();
          if (hasPlayableSegment(text)) return true;
        } else if (response.status === 401 || response.status === 403) {
          const error = new Error("No autorizado.") as Error & { status: number };
          error.status = response.status;
          throw error;
        } else if (response.status !== 503 && response.status !== 504) {
          return fail("error");
        }
      } catch (error) {
        if (inner.aborted) return fail();
        if (error && typeof error === "object" && "status" in error) {
          const status = (error as { status?: unknown }).status;
          if (status === 401 || status === 403) throw error;
        }
      }
      await sleep(retryMs, inner);
    }
    return fail();
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", onOuterAbort);
  }
}
