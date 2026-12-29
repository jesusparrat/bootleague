import { defaultAuthDbPath } from "./authStore.ts";
import { systemClock, type Clock } from "./clock.ts";
import { defaultM3uSourcesPath } from "./m3uSourcesStore.ts";
import { parseTrustedProxyIps, type TrustedProxyMatcher } from "./trustedProxy.ts";

const EXAMPLE_TOKENS = new Set([
  "cambia-esto-por-una-clave-larga",
  "changeme-dev-token",
  "ci-bootleague-token-018",
]);

export type SecureCookieMode = "auto" | "true" | "false";

export type Config = {
  host: string;
  port: number;
  publicHost: string;
  publicPort: number | null;
  publicOrigin: string | null;
  trustedProxyIps: TrustedProxyMatcher;
  publicUnauthRateLimit: number;
  publicApiRateLimit: number;
  publicHlsRateLimit: number;
  publicRateWindowMs: number;
  token: string;
  aceBase: string;
  maxSessions: number;
  maxViewers: number;
  maxHlsStreamsPerDevice: number;
  maxHlsStreamsGlobal: number;
  maxSessionsPerDevice: number;
  maxSessionsPerAccount: number;
  maxDevicesPerAccount: number;
  inviteTtlHours: number;
  inviteIpRateLimit: number;
  inviteTokenRateLimit: number;
  inviteRateWindowMs: number;
  deviceFlowStartIpRateLimit: number;
  deviceFlowApproveIpRateLimit: number;
  deviceFlowApproveCodeRateLimit: number;
  deviceFlowPollIpRateLimit: number;
  deviceFlowPollSecretRateLimit: number;
  deviceFlowRateWindowMs: number;
  deviceFlowPollRateWindowMs: number;
  sessionCookieTtlSec: number;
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
  if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error("PORT no válido.");
  const publicPort = parseOptionalPort(env.PUBLIC_PORT);
  if (publicPort !== null && publicPort === port) {
    throw new Error("PUBLIC_PORT no puede coincidir con PORT.");
  }
  const publicHost = (env.PUBLIC_HOST ?? "127.0.0.1").trim() || "127.0.0.1";
  const publicOrigin = parsePublicOrigin(env.PUBLIC_ORIGIN);
  const trustedProxyIps = parseTrustedProxyIps(env.TRUSTED_PROXY_IPS);
  return {
    host: env.HOST ?? "127.0.0.1",
    port,
    publicHost,
    publicPort,
    publicOrigin,
    trustedProxyIps,
    publicUnauthRateLimit: positive(env.PUBLIC_UNAUTH_RATE_LIMIT, 30),
    publicApiRateLimit: positive(env.PUBLIC_API_RATE_LIMIT, 300),
    publicHlsRateLimit: positive(env.PUBLIC_HLS_RATE_LIMIT, 1_200),
    publicRateWindowMs: positive(env.PUBLIC_RATE_WINDOW_MS, 60_000, MAX_TIMER_MS),
    token,
    aceBase: (env.ACE_BASE ?? "http://127.0.0.1:6878").replace(/\/$/, ""),
    maxSessions: positive(env.MAX_P2P_SESSIONS, 5),
    maxViewers: positive(env.MAX_VIEWERS_PER_SESSION, 10, MAX_VIEWERS_PER_SESSION_CAP),
    maxHlsStreamsPerDevice: positive(
      env.MAX_HLS_STREAMS_PER_DEVICE,
      8,
      MAX_HLS_STREAMS_PER_DEVICE_CAP,
    ),
    maxHlsStreamsGlobal: positive(
      env.MAX_HLS_STREAMS_GLOBAL,
      50,
      MAX_HLS_STREAMS_GLOBAL_CAP,
    ),
    maxSessionsPerDevice: positive(env.MAX_SESSIONS_PER_DEVICE, 2),
    maxSessionsPerAccount: positive(env.MAX_SESSIONS_PER_ACCOUNT, 3),
    maxDevicesPerAccount: positive(env.MAX_DEVICES_PER_ACCOUNT, 8),
    inviteTtlHours: positive(env.INVITE_TTL_HOURS, 72, 72),
    inviteIpRateLimit: positive(env.INVITE_IP_RATE_LIMIT, 20),
    inviteTokenRateLimit: positive(env.INVITE_TOKEN_RATE_LIMIT, 5),
    inviteRateWindowMs: positive(env.INVITE_RATE_WINDOW_MS, 900_000, MAX_TIMER_MS),
    deviceFlowStartIpRateLimit: positive(env.DEVICE_FLOW_START_IP_RATE_LIMIT, 10),
    deviceFlowApproveIpRateLimit: positive(env.DEVICE_FLOW_APPROVE_IP_RATE_LIMIT, 5),
    deviceFlowApproveCodeRateLimit: positive(env.DEVICE_FLOW_APPROVE_CODE_RATE_LIMIT, 5),
    deviceFlowPollIpRateLimit: positive(env.DEVICE_FLOW_POLL_IP_RATE_LIMIT, 60),
    deviceFlowPollSecretRateLimit: positive(env.DEVICE_FLOW_POLL_SECRET_RATE_LIMIT, 25),
    deviceFlowRateWindowMs: positive(env.DEVICE_FLOW_RATE_WINDOW_MS, 900_000, MAX_TIMER_MS),
    deviceFlowPollRateWindowMs: positive(env.DEVICE_FLOW_POLL_RATE_WINDOW_MS, 60_000, MAX_TIMER_MS),
    sessionCookieTtlSec: positive(env.SESSION_COOKIE_TTL_SEC, 2_592_000, MAX_HLS_COOKIE_TTL_SEC),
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

function parseOptionalPort(value: string | undefined): number | null {
  if (value == null || value.trim() === "") return null;
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) throw new Error("PUBLIC_PORT no válido.");
  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65_535) {
    throw new Error("PUBLIC_PORT no válido.");
  }
  return parsed;
}

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f || (code >= 0x80 && code <= 0x9f)) {
      return true;
    }
  }
  return false;
}

export function parsePublicOrigin(value: string | undefined): string | null {
  if (value == null) return null;
  if (hasControlChars(value)) {
    throw new Error("PUBLIC_ORIGIN contiene caracteres de control no permitidos.");
  }
  const trimmed = value.trim();
  if (trimmed === "") return null;
  if (!/^https:\/\//i.test(trimmed)) {
    throw new Error("PUBLIC_ORIGIN debe usar el esquema https://.");
  }
  if (/[?#\\@\s]/.test(trimmed)) {
    throw new Error("PUBLIC_ORIGIN no puede incluir userinfo, query, fragmento ni espacios.");
  }
  const afterScheme = trimmed.slice("https://".length);
  if (!afterScheme) {
    throw new Error("PUBLIC_ORIGIN debe incluir un host válido.");
  }
  const authority = afterScheme.endsWith("/") ? afterScheme.slice(0, -1) : afterScheme;
  if (!authority || authority.includes("/")) {
    throw new Error("PUBLIC_ORIGIN no puede incluir ruta (path).");
  }
  if (authority.startsWith("[")) {
    const closeBracket = authority.indexOf("]");
    if (closeBracket <= 1) {
      throw new Error("PUBLIC_ORIGIN contiene un host IPv6 no válido.");
    }
    const rest = authority.slice(closeBracket + 1);
    if (rest !== "") {
      if (!rest.startsWith(":")) {
        throw new Error("PUBLIC_ORIGIN contiene un puerto no válido.");
      }
      const portText = rest.slice(1);
      if (!/^[1-9]\d{0,4}$/.test(portText) || Number(portText) > 65_535) {
        throw new Error("PUBLIC_ORIGIN contiene un puerto no válido.");
      }
    }
  } else {
    const colon = authority.indexOf(":");
    if (colon >= 0) {
      if (authority.indexOf(":", colon + 1) >= 0) {
        throw new Error("PUBLIC_ORIGIN contiene un host o puerto no válido.");
      }
      const portText = authority.slice(colon + 1);
      if (!/^[1-9]\d{0,4}$/.test(portText) || Number(portText) > 65_535) {
        throw new Error("PUBLIC_ORIGIN contiene un puerto no válido.");
      }
    }
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("PUBLIC_ORIGIN no es una URL HTTPS válida.");
  }
  if (
    parsed.protocol !== "https:"
    || parsed.username !== ""
    || parsed.password !== ""
    || !parsed.hostname
    || parsed.pathname !== "/"
    || parsed.search !== ""
    || parsed.hash !== ""
    || parsed.origin === "null"
  ) {
    throw new Error("PUBLIC_ORIGIN debe ser un origen HTTPS válido sin ruta ni credenciales.");
  }
  return parsed.origin;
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
/** Tope operativo de espectadores concurrentes por sesión para evitar saturar el ancho de banda doméstico. */
const MAX_VIEWERS_PER_SESSION_CAP = 20;
/** Tope operativo de streams HLS concurrentes por dispositivo. */
const MAX_HLS_STREAMS_PER_DEVICE_CAP = 20;
/** Tope operativo global de streams HLS concurrentes en el gateway doméstico. */
const MAX_HLS_STREAMS_GLOBAL_CAP = 100;
/** Timeouts HTTP por defecto contra cabeceras y cuerpos lentos (no limitan respuestas HLS largas). */
export const DEFAULT_HTTP_HEADERS_TIMEOUT_MS = 10_000;
export const DEFAULT_HTTP_REQUEST_TIMEOUT_MS = 30_000;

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

