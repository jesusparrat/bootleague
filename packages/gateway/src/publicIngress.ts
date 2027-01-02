import type { Clock } from "./clock.ts";

export type PublicRouteMatch =
  | { allowed: false }
  | {
    allowed: true;
    kind:
      | "health_live"
      | "robots"
      | "capabilities"
      | "invite_redeem"
      | "auth_logout"
      | "device_flow_start"
      | "device_flow_poll"
      | "api"
      | "hls"
      | "static";
  };

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export function isMutatingMethod(method: string | undefined): boolean {
  return Boolean(method && MUTATING_METHODS.has(method.toUpperCase()));
}

const UNSAFE_ENCODED_OR_NUL = /%(?:00|25|2e|2f|5c)/i;

/**
 * Rechaza rutas malformadas o con traversal/doble codificación antes de normalizar
 * o consultar la allowlist. Solo inspecciona la parte de ruta (nunca la query string).
 */
export function hasUnsafeRawPath(rawUrl: string | undefined, parsedPathname: string): boolean {
  const raw = rawUrl ?? "/";
  const rawPath = raw.split(/[?#]/, 1)[0] ?? "";
  if (!rawPath.startsWith("/")) return true;
  for (const candidate of [rawPath, parsedPathname]) {
    if (candidate.includes("\0")) return true;
    if (candidate.includes("\\")) return true;
    if (candidate.includes("//")) return true;
    if (candidate.includes("..")) return true;
    if (UNSAFE_ENCODED_OR_NUL.test(candidate)) return true;
  }
  return false;
}

const PUBLIC_API_ROUTES: ReadonlyArray<{ method: string; pattern: RegExp }> = [
  { method: "GET", pattern: /^\/v1\/me$/ },
  { method: "GET", pattern: /^\/v1\/stats$/ },
  { method: "GET", pattern: /^\/v1\/catalog$/ },
  { method: "GET", pattern: /^\/v1\/events$/ },
  { method: "GET", pattern: /^\/v1\/logo$/ },
  { method: "POST", pattern: /^\/v1\/sessions$/ },
  { method: "GET", pattern: /^\/v1\/sessions\/[^/]+\/stat$/ },
  { method: "DELETE", pattern: /^\/v1\/sessions\/[^/]+\/viewers\/[^/]+$/ },
  { method: "POST", pattern: /^\/v1\/sources\/[^/]+\/health$/ },
  { method: "POST", pattern: /^\/v1\/device-flow\/approve$/ },
  { method: "DELETE", pattern: /^\/v1\/hls\/auth$/ },
];

const PUBLIC_HLS_ROUTES: ReadonlyArray<{ method: string; pattern: RegExp }> = [
  { method: "GET", pattern: /^\/v1\/hls\/[^/]+\/index\.m3u8$/ },
  { method: "GET", pattern: /^\/v1\/hls\/[^/]+\/media$/ },
];

/**
 * Allowlist explícita de (método, ruta) del listener público.
 * Nunca admite HEAD, OPTIONS, rutas admin, /health, /health/ready ni /v1/pairing*.
 */
export function classifyPublicRoute(
  method: string | undefined,
  pathname: string,
  hasWebRoot: boolean,
): PublicRouteMatch {
  if (!method) return { allowed: false };
  if (method === "GET" && pathname === "/health/live") {
    return { allowed: true, kind: "health_live" };
  }
  if (method === "GET" && pathname === "/robots.txt") {
    return { allowed: true, kind: "robots" };
  }
  if (method === "GET" && pathname === "/v1/capabilities") {
    return { allowed: true, kind: "capabilities" };
  }
  if (method === "POST" && pathname === "/v1/invites/redeem") {
    return { allowed: true, kind: "invite_redeem" };
  }
  if (method === "POST" && pathname === "/v1/auth/logout") {
    return { allowed: true, kind: "auth_logout" };
  }
  if (method === "POST" && pathname === "/v1/device-flow/start") {
    return { allowed: true, kind: "device_flow_start" };
  }
  if (method === "POST" && pathname === "/v1/device-flow/poll") {
    return { allowed: true, kind: "device_flow_poll" };
  }
  for (const route of PUBLIC_HLS_ROUTES) {
    if (method === route.method && route.pattern.test(pathname)) {
      return { allowed: true, kind: "hls" };
    }
  }
  for (const route of PUBLIC_API_ROUTES) {
    if (method === route.method && route.pattern.test(pathname)) {
      return { allowed: true, kind: "api" };
    }
  }
  if (
    method === "GET"
    && hasWebRoot
    && pathname !== "/v1"
    && !pathname.startsWith("/v1/")
    && pathname !== "/health"
    && !pathname.startsWith("/health/")
  ) {
    return { allowed: true, kind: "static" };
  }
  return { allowed: false };
}

export type RateLimitResult =
  | { ok: true }
  | { ok: false; retryAfterSec: number };

export type BoundedRateLimiter = {
  consume(key: string): RateLimitResult;
  deleteKey(key: string): void;
  size(): number;
};

export const DEFAULT_RATE_LIMIT_MAX_KEYS = 10_000;

/**
 * Limitador por ventana deslizante con cota máxima de claves en memoria.
 * Cuando el Map alcanza maxKeys tras purgar entradas caducadas, nunca expulsa
 * entradas activas: rechaza las claves nuevas con ok: false (429) hasta que caduquen.
 */
export function createBoundedRateLimiter(opts: {
  limit: number;
  windowMs: number;
  maxKeys?: number;
  clock: Clock;
}): BoundedRateLimiter {
  const maxKeys = opts.maxKeys ?? DEFAULT_RATE_LIMIT_MAX_KEYS;
  const hits = new Map<string, number[]>();

  function pruneExpired(now: number): void {
    const cutoff = now - opts.windowMs;
    for (const [key, timestamps] of hits) {
      const fresh = timestamps.filter((at) => at > cutoff);
      if (fresh.length === 0) {
        hits.delete(key);
      } else if (fresh.length !== timestamps.length) {
        hits.set(key, fresh);
      }
    }
  }

  function earliestRetryAfterSec(now: number): number {
    let earliest = Number.POSITIVE_INFINITY;
    for (const timestamps of hits.values()) {
      const first = timestamps[0];
      if (first !== undefined && first < earliest) {
        earliest = first;
      }
    }
    if (!Number.isFinite(earliest)) return 1;
    return Math.max(1, Math.ceil((earliest + opts.windowMs - now) / 1_000));
  }

  return {
    consume(key) {
      const now = opts.clock.now();
      const cutoff = now - opts.windowMs;
      const existing = hits.get(key);
      if (existing !== undefined) {
        const fresh = existing.filter((at) => at > cutoff);
        if (fresh.length >= opts.limit) {
          hits.set(key, fresh);
          const oldest = fresh[0] ?? now;
          return {
            ok: false,
            retryAfterSec: Math.max(1, Math.ceil((oldest + opts.windowMs - now) / 1_000)),
          };
        }
        fresh.push(now);
        hits.set(key, fresh);
        return { ok: true };
      }

      if (hits.size >= maxKeys) {
        pruneExpired(now);
        if (hits.size >= maxKeys) {
          return { ok: false, retryAfterSec: earliestRetryAfterSec(now) };
        }
      }
      hits.set(key, [now]);
      return { ok: true };
    },

    deleteKey(key) {
      hits.delete(key);
    },

    size() {
      return hits.size;
    },
  };
}
