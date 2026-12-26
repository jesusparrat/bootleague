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

  const cache = new Map<string, string>();
  const inFlight = new Map<string, Promise<string | null>>();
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

  return {
    async load(rawUrl, signal) {
      if (disposed || signal?.aborted) return null;
      const key = normalizeLogoUrl(rawUrl);
      if (!key) return null;

      const cached = cache.get(key);
      if (cached) {
        touch(key, cached);
        return cached;
      }

      const pending = inFlight.get(key);
      if (pending) return pending;

      const promise = (async (): Promise<string | null> => {
        try {
          const blob = await opts.fetchLogo(key, signal);
          if (disposed || signal?.aborted || blob.size === 0) return null;
          const objectUrl = createUrl(blob);
          if (disposed) {
            revokeUrl(objectUrl);
            return null;
          }
          const existing = cache.get(key);
          if (existing) revokeUrl(existing);
          touch(key, objectUrl);
          evictIfNeeded();
          return objectUrl;
        } catch {
          return null;
        } finally {
          inFlight.delete(key);
        }
      })();

      inFlight.set(key, promise);
      return promise;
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
      inFlight.clear();
      clear();
    },

    size() {
      return cache.size;
    },
  };
}
