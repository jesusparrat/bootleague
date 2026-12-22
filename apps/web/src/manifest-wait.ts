export const MANIFEST_DEADLINE_MS = 35_000;

export type ManifestWaitOptions = {
  deadlineMs?: number;
  retryMs?: number;
  maxAttempts?: number;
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
  token: string,
  signal: AbortSignal,
  options: ManifestWaitOptions = {},
): Promise<boolean> {
  const deadlineMs = options.deadlineMs ?? MANIFEST_DEADLINE_MS;
  const retryMs = options.retryMs ?? 1_000;
  const maxAttempts = options.maxAttempts ?? 25;

  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), deadlineMs);
  const onOuterAbort = () => deadline.abort();
  signal.addEventListener("abort", onOuterAbort, { once: true });
  if (signal.aborted) deadline.abort();
  const inner = deadline.signal;

  try {
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      if (inner.aborted) return false;
      try {
        const response = await fetch(manifestUrl, {
          headers: { authorization: `Bearer ${token}` },
          credentials: "same-origin",
          signal: inner,
        });
        if (response.status === 200) {
          const text = await response.text();
          if (hasPlayableSegment(text)) return true;
        } else if (response.status !== 503 && response.status !== 504) {
          return false;
        }
      } catch {
        if (inner.aborted) return false;
      }
      await sleep(retryMs, inner);
    }
    return false;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", onOuterAbort);
  }
}
