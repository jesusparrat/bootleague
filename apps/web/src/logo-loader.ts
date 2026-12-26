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
 * explícita para evitar fugas de memoria sin revocar logos activos en el DOM.
 */
export function createLogoLoader(opts: LogoLoaderOptions): LogoLoader {
  const maxEntries = Math.max(1, opts.maxEntries ?? DEFAULT_LOGO_CACHE_SIZE);
  const createUrl = opts.createObjectURL ?? ((blob: Blob) => URL.createObjectURL(blob));
  const revokeUrl = opts.revokeObjectURL ?? ((url: string) => URL.revokeObjectURL(url));

  type CacheEntry = {
    objectUrl: string;
    activeRefs: number;
  };

  type InFlightEntry = {
    controller: AbortController;
    subscribers: number;
    retainers: Set<(entry: CacheEntry) => void>;
    promise: Promise<CacheEntry | null>;
  };

  const cache = new Map<string, CacheEntry>();
  const inFlight = new Map<string, InFlightEntry>();
  let disposed = false;

  function touch(key: string, entry: CacheEntry): void {
    cache.delete(key);
    cache.set(key, entry);
  }

  function retain(entry: CacheEntry, signal?: AbortSignal): void {
    if (!signal || signal.aborted || disposed) return;
    entry.activeRefs += 1;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      signal.removeEventListener("abort", release);
      entry.activeRefs = Math.max(0, entry.activeRefs - 1);
      if (!disposed) {
        evictIfNeeded();
      }
    };
    signal.addEventListener("abort", release, { once: true });
  }

  function evictIfNeeded(): void {
    if (cache.size <= maxEntries) return;
    for (const [key, entry] of cache) {
      if (cache.size <= maxEntries) break;
      if (entry.activeRefs > 0) continue;
      cache.delete(key);
      revokeUrl(entry.objectUrl);
    }
  }

  function clear(): void {
    for (const entry of cache.values()) {
      revokeUrl(entry.objectUrl);
    }
    cache.clear();
  }

  function startInFlight(key: string): InFlightEntry {
    const controller = new AbortController();
    const entry: InFlightEntry = {
      controller,
      subscribers: 0,
      retainers: new Set(),
      promise: Promise.resolve(null),
    };

    entry.promise = (async (): Promise<CacheEntry | null> => {
      try {
        const blob = await opts.fetchLogo(key, controller.signal);
        if (disposed || controller.signal.aborted || blob.size === 0) return null;
        const objectUrl = createUrl(blob);
        if (disposed || controller.signal.aborted) {
          revokeUrl(objectUrl);
          return null;
        }
        const existing = cache.get(key);
        if (existing && existing.objectUrl !== objectUrl && existing.activeRefs === 0) {
          revokeUrl(existing.objectUrl);
        }
        const cacheEntry: CacheEntry = { objectUrl, activeRefs: 0 };
        touch(key, cacheEntry);
        for (const onReady of entry.retainers) {
          onReady(cacheEntry);
        }
        entry.retainers.clear();
        evictIfNeeded();
        return cacheEntry;
      } catch {
        return null;
      } finally {
        entry.retainers.clear();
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
        retain(cached, signal);
        return Promise.resolve(cached.objectUrl);
      }

      const entry = inFlight.get(key) ?? startInFlight(key);
      entry.subscribers += 1;

      if (!signal) {
        return entry.promise.then((result) => {
          entry.subscribers = Math.max(0, entry.subscribers - 1);
          return disposed || !result ? null : result.objectUrl;
        });
      }

      return new Promise<string | null>((resolve) => {
        let settled = false;

        const onReady = (cacheEntry: CacheEntry) => {
          retain(cacheEntry, signal);
        };
        entry.retainers.add(onReady);

        const finish = (value: string | null) => {
          if (settled) return;
          settled = true;
          signal.removeEventListener("abort", onAbort);
          entry.retainers.delete(onReady);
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
          if (disposed || signal.aborted || !result) {
            finish(null);
            return;
          }
          finish(result.objectUrl);
        });
      });
    },

    revoke(rawUrl) {
      const key = normalizeLogoUrl(rawUrl);
      if (!key) return;
      const entry = cache.get(key);
      if (!entry) return;
      cache.delete(key);
      revokeUrl(entry.objectUrl);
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
