export type LogoLoaderOptions = {
  fetchLogo: (url: string, signal?: AbortSignal) => Promise<Blob>;
  maxEntries?: number;
  createObjectURL?: (blob: Blob) => string;
  revokeObjectURL?: (url: string) => void;
};

export type LogoLoader = {
  load(rawUrl: string, signal?: AbortSignal): Promise<string | null>;
  revoke(rawUrl: string): void;
  clear(): void;
  dispose(): void;
  size(): number;
};

export const DEFAULT_LOGO_CACHE_SIZE = 64;

function normalizeLogoUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (parsed.username !== "" || parsed.password !== "") return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

/**
 * Carga logos de canal mediante fetch autenticado al gateway (/v1/logo),
 * devuelve blob: URLs y mantiene una caché LRU acotada con revocación
 * explícita para evitar fugas de memoria.
 */
export function createLogoLoader(opts: LogoLoaderOptions): LogoLoader {
  const maxEntries = Math.max(1, opts.maxEntries ?? DEFAULT_LOGO_CACHE_SIZE);
  const createUrl = opts.createObjectURL ?? ((blob: Blob) => URL.createObjectURL(blob));
  const revokeUrl = opts.revokeObjectURL ?? ((url: string) => URL.revokeObjectURL(url));

  type InFlightEntry = {
    controller: AbortController;
    subscribers: number;
    promise: Promise<string | null>;
  };

  const cache = new Map<string, string>();
  const inFlight = new Map<string, InFlightEntry>();
  let disposed = false;

  function touch(key: string, objectUrl: string): void {
    cache.delete(key);
    cache.set(key, objectUrl);
  }

  function evictIfNeeded(): void {
    while (cache.size > maxEntries) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey === undefined) break;
      const oldestUrl = cache.get(oldestKey);
      cache.delete(oldestKey);
      if (oldestUrl) revokeUrl(oldestUrl);
    }
  }

  function clear(): void {
    for (const objectUrl of cache.values()) {
      revokeUrl(objectUrl);
    }
    cache.clear();
  }

  function startInFlight(key: string): InFlightEntry {
    const controller = new AbortController();
    const entry: InFlightEntry = {
      controller,
      subscribers: 0,
      promise: Promise.resolve(null),
    };

    entry.promise = (async (): Promise<string | null> => {
      try {
        const blob = await opts.fetchLogo(key, controller.signal);
        if (disposed || controller.signal.aborted || blob.size === 0) return null;
        const objectUrl = createUrl(blob);
        if (disposed || controller.signal.aborted) {
          revokeUrl(objectUrl);
          return null;
        }
        const existing = cache.get(key);
        if (existing && existing !== objectUrl) revokeUrl(existing);
        touch(key, objectUrl);
        evictIfNeeded();
        return objectUrl;
      } catch {
        return null;
      } finally {
        if (inFlight.get(key) === entry) {
          inFlight.delete(key);
        }
      }
    })();

    inFlight.set(key, entry);
    return entry;
  }

  return {
    load(rawUrl, signal) {
      if (disposed || signal?.aborted) return Promise.resolve(null);
      const key = normalizeLogoUrl(rawUrl);
      if (!key) return Promise.resolve(null);

      const cached = cache.get(key);
      if (cached) {
        touch(key, cached);
        return Promise.resolve(cached);
      }

      const entry = inFlight.get(key) ?? startInFlight(key);
      entry.subscribers += 1;

      if (!signal) {
        return entry.promise.then((result) => {
          entry.subscribers = Math.max(0, entry.subscribers - 1);
          return disposed ? null : result;
        });
      }

      return new Promise<string | null>((resolve) => {
        let settled = false;

        const finish = (value: string | null) => {
          if (settled) return;
          settled = true;
          signal.removeEventListener("abort", onAbort);
          entry.subscribers = Math.max(0, entry.subscribers - 1);
          resolve(value);
        };

        const onAbort = () => {
          if (settled) return;
          finish(null);
          if (entry.subscribers === 0) {
            entry.controller.abort();
            if (inFlight.get(key) === entry) {
              inFlight.delete(key);
            }
          }
        };

        signal.addEventListener("abort", onAbort, { once: true });

        void entry.promise.then((result) => {
          finish(disposed || signal.aborted ? null : result);
        });
      });
    },

    revoke(rawUrl) {
      const key = normalizeLogoUrl(rawUrl);
      if (!key) return;
      const objectUrl = cache.get(key);
      if (!objectUrl) return;
      cache.delete(key);
      revokeUrl(objectUrl);
    },

    clear,

    dispose() {
      disposed = true;
      for (const entry of inFlight.values()) {
        entry.controller.abort();
      }
      inFlight.clear();
      clear();
    },

    size() {
      return cache.size;
    },
  };
}
