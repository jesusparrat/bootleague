import { defaultAuthDbPath } from "./authStore.ts";
import { systemClock, type Clock } from "./clock.ts";
import { defaultM3uSourcesPath } from "./m3uSourcesStore.ts";

const EXAMPLE_TOKENS = new Set([
  "cambia-esto-por-una-clave-larga",
  "changeme-dev-token",
  "ci-bootleague-token-018",
]);

export type SecureCookieMode = "auto" | "true" | "false";

export type Config = {
  host: string;
  port: number;
  token: string;
  aceBase: string;
  maxSessions: number;
  maxViewers: number;
  maxSessionsPerDevice: number;
  sessionOpenRateLimit: number;
  sessionOpenRateWindowMs: number;
  ttlMs: number;
  viewerGraceMs: number;
  startupTimeoutMs: number;
  hlsCookieTtlSec: number;
  secureCookie: SecureCookieMode;
  corsOrigins: string[];
  webRoot: string | null;
  catalogPath: string;
  m3uSourcesPath: string;
  authDbPath: string;
  nodeEnv: string;
  clock: Clock;
};

export function loadConfig(env: NodeJS.ProcessEnv, clock: Clock = systemClock()): Config {
  const token = env.BOOTLEAGUE_TOKEN ?? "";
  if (!token) throw new Error("BOOTLEAGUE_TOKEN es obligatorio.");
  const nodeEnv = env.NODE_ENV ?? "development";
  if (nodeEnv === "production") {
    if (token.length < 16) throw new Error("BOOTLEAGUE_TOKEN es demasiado corto para producción.");
    if (EXAMPLE_TOKENS.has(token)) throw new Error("BOOTLEAGUE_TOKEN de ejemplo no vale en producción.");
  }
  const corsOrigins = (env.BOOTLEAGUE_CORS_ORIGINS ?? "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);
  if (corsOrigins.includes("*")) throw new Error("BOOTLEAGUE_CORS_ORIGINS no admite *.");
  for (const origin of corsOrigins) {
    let parsed: URL;
    try {
      parsed = new URL(origin);
    } catch {
      throw new Error(`Origen CORS no válido: ${origin}`);
    }
    if (parsed.origin !== origin) throw new Error(`Origen CORS no válido: ${origin}`);
  }
  const port = Number(env.PORT ?? 8080);
  if (!Number.isInteger(port) || port < 1) throw new Error("PORT no válido.");
  return {
    host: env.HOST ?? "127.0.0.1",
    port,
    token,
    aceBase: (env.ACE_BASE ?? "http://127.0.0.1:6878").replace(/\/$/, ""),
    maxSessions: positive(env.MAX_P2P_SESSIONS, 5),
    maxViewers: positive(env.MAX_VIEWERS_PER_SESSION, 10),
    maxSessionsPerDevice: positive(env.MAX_SESSIONS_PER_DEVICE, 2),
    sessionOpenRateLimit: positive(env.SESSION_OPEN_RATE_LIMIT, 15),
    sessionOpenRateWindowMs: positive(env.SESSION_OPEN_RATE_WINDOW_MS, 60_000, MAX_TIMER_MS),
    ttlMs: positive(env.SESSION_TTL_MS, 120_000, MAX_TIMER_MS),
    viewerGraceMs: nonNegativeInt(
      env.SESSION_VIEWER_GRACE_MS,
      env.NODE_ENV === "test" ? 0 : 45_000,
      MAX_TIMER_MS,
    ),
    startupTimeoutMs: nonNegativeInt(
      env.SESSION_STARTUP_TIMEOUT_MS,
      25_000,
      MAX_TIMER_MS,
    ),
    // Cookie Max-Age y exp en ms (ttlSec * 1000); no alimenta setTimeout.
    hlsCookieTtlSec: positive(env.HLS_COOKIE_TTL_SEC, 14_400, MAX_HLS_COOKIE_TTL_SEC),
    secureCookie: parseSecureCookie(env.BOOTLEAGUE_SECURE_COOKIE),
    corsOrigins,
    webRoot: env.WEB_ROOT ? env.WEB_ROOT : null,
    catalogPath: env.CATALOG_PATH ?? "data/catalog.json",
    m3uSourcesPath: env.M3U_SOURCES_PATH ?? defaultM3uSourcesPath(env.CATALOG_PATH ?? "data/catalog.json"),
    authDbPath: env.BOOTLEAGUE_AUTH_DB ?? defaultAuthDbPath(env.CATALOG_PATH ?? "data/catalog.json"),
    nodeEnv,
    clock,
  };
}

function parseSecureCookie(value: string | undefined): SecureCookieMode {
  if (value == null || value === "") return "auto";
  const normalized = value.trim().toLowerCase();
  if (normalized === "auto" || normalized === "true" || normalized === "false") return normalized;
  throw new Error("BOOTLEAGUE_SECURE_COOKIE solo admite auto, true o false.");
}

/** Tope de Node.js para retrasos de setTimeout (entero de 32 bits con signo). */
const MAX_TIMER_MS = 2_147_483_647;
/** Tope para que ttlSec * 1000 siga siendo un entero seguro al firmar la cookie HLS. */
const MAX_HLS_COOKIE_TTL_SEC = Math.floor(Number.MAX_SAFE_INTEGER / 1_000);

function positive(value: string | undefined, fallback: number, max?: number): number {
  if (value == null || value === "") return fallback;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new Error("Límite numérico no válido.");
  }
  if (max != null && parsed > max) {
    throw new Error("Límite numérico no válido.");
  }
  return parsed;
}

function nonNegativeInt(value: string | undefined, fallback: number, max?: number): number {
  if (value == null || value === "") return fallback;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new Error("Límite numérico no válido.");
  }
  if (max != null && parsed > max) {
    throw new Error("Límite numérico no válido.");
  }
  return parsed;
}

