export const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;
export const READ_RETRY_DELAYS_MS = [600, 1_400] as const;
export const BOOT_RETRY_DELAYS_MS = [400, 800, 1_600, 3_200, 5_000] as const;
export const MAX_RETRY_WAIT_MS = 15_000;
export const CAPABILITIES_BOOT_CAP_MS = 60_000;
export const AUTH_CHUNK_RELOAD_KEY = "bootleague.authChunkReload";

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export function isTransientStatus(status: number): boolean {
  return status === 502 || status === 503 || status === 504;
}

/** Fallos de carga que no invalidan la sesión: timeout, cuota, proxy caído o red. */
export function isRecoverableLoadStatus(status: number): boolean {
  return status === 0 || status === 408 || status === 429 || status >= 500;
}

/** Arranque: solo 408, 429, 502, 503 y red. El resto es permanente. */
export function isRecoverableCapabilitiesStatus(status: number): boolean {
  return status === 0 || status === 408 || status === 429 || status === 502 || status === 503;
}

export function retryWaitMs(baseDelayMs: number, retryAfterSec?: number): number {
  const fromHeader = typeof retryAfterSec === "number" && Number.isFinite(retryAfterSec) && retryAfterSec > 0
    ? Math.ceil(retryAfterSec * 1000)
    : 0;
  return Math.min(MAX_RETRY_WAIT_MS, Math.max(baseDelayMs, fromHeader));
}

export function readRetryAfterSec(error: unknown): number | undefined {
  if (!error || typeof error !== "object") return undefined;
  const value = (error as { retryAfterSec?: unknown }).retryAfterSec;
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

export function isTimeoutError(error: unknown): boolean {
  return error instanceof Error && error.name === "TimeoutError";
}

function createTimeoutError(): Error {
  const err = new Error("Tiempo de espera agotado.");
  err.name = "TimeoutError";
  return err;
}

export async function fetchWithTimeout(
  fetchImpl: FetchLike,
  input: string,
  init: RequestInit = {},
  timeoutMs: number = DEFAULT_REQUEST_TIMEOUT_MS,
): Promise<Response> {
  const controller = new AbortController();
  const outer = init.signal;
  let timedOut = false;

  const onOuterAbort = () => {
    controller.abort(outer?.reason);
  };

  if (outer) {
    if (outer.aborted) {
      controller.abort(outer.reason);
    } else {
      outer.addEventListener("abort", onOuterAbort, { once: true });
    }
  }

  const timer = timeoutMs > 0
    ? setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, timeoutMs)
    : null;

  try {
    return await fetchImpl(input, { ...init, signal: controller.signal });
  } catch (error) {
    if (timedOut && !outer?.aborted) {
      throw createTimeoutError();
    }
    throw error;
  } finally {
    if (timer !== null) clearTimeout(timer);
    outer?.removeEventListener("abort", onOuterAbort);
  }
}

export type RetryTransientOptions = {
  delaysMs?: readonly number[];
  shouldRetry: (error: unknown) => boolean;
  sleep?: (ms: number) => Promise<void>;
};

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function retryTransient<T>(
  run: () => Promise<T>,
  opts: RetryTransientOptions,
): Promise<T> {
  const delays = opts.delaysMs ?? READ_RETRY_DELAYS_MS;
  const sleep = opts.sleep ?? defaultSleep;
  let attempt = 0;
  for (;;) {
    try {
      return await run();
    } catch (error) {
      if (attempt >= delays.length || !opts.shouldRetry(error)) {
        throw error;
      }
      const waitMs = retryWaitMs(delays[attempt] ?? 0, readRetryAfterSec(error));
      attempt += 1;
      await sleep(waitMs);
    }
  }
}

export type ClearCacheOptions = {
  sw?: { getRegistrations(): Promise<readonly { unregister(): Promise<boolean> }[]> };
  cacheStorage?: Pick<CacheStorage, "keys" | "delete">;
  reload?: () => void;
};

/**
 * Desregistra Service Workers y borra solo las cachés propias `bootleague-*`
 * antes de recargar, para salir de un shell antiguo en Safari/móvil.
 */
export async function clearBootLeagueCachesAndReload(opts: ClearCacheOptions = {}): Promise<void> {
  const sw = opts.sw ?? (typeof navigator !== "undefined" && "serviceWorker" in navigator ? navigator.serviceWorker : undefined);
  const cacheStorage = opts.cacheStorage ?? (typeof caches !== "undefined" ? caches : undefined);
  const reload = opts.reload ?? (() => {
    if (typeof window !== "undefined") window.location.reload();
  });

  if (sw) {
    try {
      const registrations = await sw.getRegistrations();
      await Promise.all(registrations.map((reg) => reg.unregister().catch(() => false)));
    } catch {
      // Mejor esfuerzo: seguimos con el borrado de caché y recarga.
    }
  }

  if (cacheStorage) {
    try {
      const keys = await cacheStorage.keys();
      const own = keys.filter((key) => key.startsWith("bootleague-"));
      await Promise.all(own.map((key) => cacheStorage.delete(key).catch(() => false)));
    } catch {
      // Mejor esfuerzo.
    }
  }

  reload();
}
