import type { Clock } from "./clock.ts";
import {
  safeFetchBytes,
  SafeFetchError,
  type SafeFetchResolver,
  type SafeFetchTransport,
} from "./safeFetch.ts";

export const LOGO_MAX_BYTES = 256 * 1024;
export const LOGO_DEFAULT_TIMEOUT_MS = 5_000;
export const LOGO_DEFAULT_RATE_LIMIT = 30;
export const LOGO_DEFAULT_RATE_WINDOW_MS = 60_000;
export const LOGO_DEFAULT_MAX_CONCURRENCY = 10;
export const LOGO_DEFAULT_CACHE_MAX_ENTRIES = 128;
export const LOGO_DEFAULT_CACHE_TTL_MS = 60 * 60 * 1000;
export const LOGO_DEFAULT_MAX_REDIRECTS = 2;

export type LogoMime = "image/png" | "image/jpeg" | "image/webp";

export type LogoProxyOptions = {
  clock: Clock;
  maxBytes?: number;
  timeoutMs?: number;
  rateLimit?: number;
  rateWindowMs?: number;
  maxConcurrency?: number;
  cacheMaxEntries?: number;
  cacheTtlMs?: number;
  maxRedirects?: number;
  resolver?: SafeFetchResolver;
  transport?: SafeFetchTransport;
};

export type LogoProxyResult =
  | { ok: true; status: 200; mime: LogoMime; body: Buffer }
  | {
    ok: false;
    status: 400 | 403 | 413 | 415 | 429 | 502 | 503 | 504;
    code: string;
    error: string;
    retryAfterSec?: number;
  };

export type LogoProxy = {
  fetchLogo(deviceId: string, rawUrl: string, signal?: AbortSignal): Promise<LogoProxyResult>;
};

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG_MAGIC = Buffer.from([0xff, 0xd8, 0xff]);
const RIFF_MAGIC = Buffer.from("RIFF", "ascii");
const WEBP_MAGIC = Buffer.from("WEBP", "ascii");

/**
 * Detecta el MIME real del logo por firma binaria (magic bytes).
 * Solo admite PNG, JPEG y WebP. Excluye SVG, GIF, AVIF y cualquier otro formato.
 */
export function detectLogoMime(bytes: Buffer): LogoMime | null {
  if (bytes.byteLength >= PNG_MAGIC.byteLength && bytes.subarray(0, 8).equals(PNG_MAGIC)) {
    return "image/png";
  }
  if (bytes.byteLength >= JPEG_MAGIC.byteLength && bytes.subarray(0, 3).equals(JPEG_MAGIC)) {
    return "image/jpeg";
  }
  if (
    bytes.byteLength >= 12
    && bytes.subarray(0, 4).equals(RIFF_MAGIC)
    && bytes.subarray(8, 12).equals(WEBP_MAGIC)
  ) {
    return "image/webp";
  }
  return null;
}

type LogoCacheEntry = {
  mime: LogoMime;
  body: Buffer;
  expiresAt: number;
};

export function createLogoProxy(opts: LogoProxyOptions): LogoProxy {
  const maxBytes = opts.maxBytes ?? LOGO_MAX_BYTES;
  const timeoutMs = opts.timeoutMs ?? LOGO_DEFAULT_TIMEOUT_MS;
  const rateLimit = opts.rateLimit ?? LOGO_DEFAULT_RATE_LIMIT;
  const rateWindowMs = opts.rateWindowMs ?? LOGO_DEFAULT_RATE_WINDOW_MS;
  const maxConcurrency = opts.maxConcurrency ?? LOGO_DEFAULT_MAX_CONCURRENCY;
  const cacheMaxEntries = opts.cacheMaxEntries ?? LOGO_DEFAULT_CACHE_MAX_ENTRIES;
  const cacheTtlMs = opts.cacheTtlMs ?? LOGO_DEFAULT_CACHE_TTL_MS;
  const maxRedirects = opts.maxRedirects ?? LOGO_DEFAULT_MAX_REDIRECTS;
  const hitsByDevice = new Map<string, number[]>();
  const cache = new Map<string, LogoCacheEntry>();
  let inFlight = 0;

  function pruneExpiredHits(now: number): void {
    for (const [id, timestamps] of hitsByDevice) {
      const active = timestamps.filter((at) => now - at < rateWindowMs);
      if (active.length === 0) {
        hitsByDevice.delete(id);
      } else if (active.length !== timestamps.length) {
        hitsByDevice.set(id, active);
      }
    }
  }

  function consumeRateLimit(deviceId: string): { ok: true } | { ok: false; retryAfterSec: number } {
    const now = opts.clock.now();
    pruneExpiredHits(now);
    const hits = hitsByDevice.get(deviceId) ?? [];
    if (hits.length >= rateLimit) {
      const oldest = hits[0] ?? now;
      hitsByDevice.set(deviceId, hits);
      return {
        ok: false,
        retryAfterSec: Math.max(1, Math.ceil((oldest + rateWindowMs - now) / 1000)),
      };
    }
    hits.push(now);
    hitsByDevice.set(deviceId, hits);
    return { ok: true };
  }

  function readCache(key: string): LogoCacheEntry | null {
    if (cacheMaxEntries <= 0 || cacheTtlMs <= 0) return null;
    const entry = cache.get(key);
    if (!entry) return null;
    if (opts.clock.now() >= entry.expiresAt) {
      cache.delete(key);
      return null;
    }
    // Refresca posición LRU.
    cache.delete(key);
    cache.set(key, entry);
    return entry;
  }

  function writeCache(key: string, mime: LogoMime, body: Buffer): void {
    if (cacheMaxEntries <= 0 || cacheTtlMs <= 0) return;
    if (cache.has(key)) {
      cache.delete(key);
    } else if (cache.size >= cacheMaxEntries) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey !== undefined) cache.delete(oldestKey);
    }
    cache.set(key, {
      mime,
      body,
      expiresAt: opts.clock.now() + cacheTtlMs,
    });
  }

  return {
    async fetchLogo(deviceId, rawUrl, signal) {
      const trimmed = rawUrl.trim();
      if (!trimmed) {
        return {
          ok: false,
          status: 400,
          code: "invalid_url",
          error: "Indica el parámetro url.",
        };
      }

      const cached = readCache(trimmed);
      if (cached) {
        return {
          ok: true,
          status: 200,
          mime: cached.mime,
          body: cached.body,
        };
      }

      if (inFlight >= maxConcurrency) {
        return {
          ok: false,
          status: 503,
          code: "logo_concurrency_limit",
          error: "El proxy de logos está ocupado. Inténtalo de nuevo en un segundo.",
          retryAfterSec: 1,
        };
      }

      const rate = consumeRateLimit(deviceId);
      if (!rate.ok) {
        return {
          ok: false,
          status: 429,
          code: "logo_rate_limit",
          error: "Demasiadas peticiones de logo. Espera un momento.",
          retryAfterSec: rate.retryAfterSec,
        };
      }

      inFlight += 1;
      try {
        const fetched = await safeFetchBytes(trimmed, {
          allowHttp: true,
          maxBytes,
          maxRedirects,
          timeoutMs,
          signal,
          resolver: opts.resolver,
          transport: opts.transport,
          headers: {
            accept: "image/png, image/jpeg, image/webp",
          },
        });

        const mime = detectLogoMime(fetched.body);
        if (!mime) {
          return {
            ok: false,
            status: 415,
            code: "unsupported_logo_type",
            error: "Solo se admiten logos PNG, JPEG o WebP válidos.",
          };
        }

        writeCache(trimmed, mime, fetched.body);
        return {
          ok: true,
          status: 200,
          mime,
          body: fetched.body,
        };
      } catch (error) {
        if (error instanceof SafeFetchError) {
          return mapSafeFetchError(error);
        }
        return {
          ok: false,
          status: 502,
          code: "logo_fetch_failed",
          error: "No se ha podido descargar el logo.",
        };
      } finally {
        inFlight -= 1;
      }
    },
  };
}

function mapSafeFetchError(error: SafeFetchError): LogoProxyResult {
  switch (error.code) {
    case "invalid_url":
      return { ok: false, status: 400, code: error.code, error: "La URL del logo no es válida." };
    case "protocol_not_allowed":
      return { ok: false, status: 400, code: error.code, error: "Solo se admiten URLs http o https." };
    case "credentials_not_allowed":
      return { ok: false, status: 400, code: error.code, error: "No se permiten credenciales en la URL." };
    case "ip_blocked":
      return { ok: false, status: 403, code: error.code, error: "La dirección de destino no está permitida." };
    case "too_many_redirects":
    case "invalid_redirect":
      return {
        ok: false,
        status: 502,
        code: "redirect_not_allowed",
        error: "Las redirecciones no están permitidas para logos.",
      };
    case "response_too_large":
      return {
        ok: false,
        status: 413,
        code: error.code,
        error: "El logo supera el tamaño máximo de 256 KB.",
      };
    case "timeout":
      return {
        ok: false,
        status: 504,
        code: error.code,
        error: "Tiempo de espera agotado al descargar el logo.",
      };
    case "http_error":
    case "dns_failed":
    case "network_error":
    default:
      return {
        ok: false,
        status: 502,
        code: error.code,
        error: "No se ha podido obtener el logo remoto.",
      };
  }
}
