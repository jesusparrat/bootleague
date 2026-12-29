import { createHmac, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { SecureCookieMode } from "./config.ts";
import type { TrustedProxyMatcher } from "./trustedProxy.ts";

const QUERY_KEYS = new Set(["token", "access_token", "api_key", "apikey", "invite"]);

export type SecureCookieRequest = {
  encrypted?: boolean;
  remoteAddress?: string | null;
  forwardedProto?: string | null;
  trustedProxies?: TrustedProxyMatcher;
};

/** Solo proxies locales de confianza (p. ej. Tailscale Serve) o listados en TRUSTED_PROXY_IPS. */
export function isTrustedProxyAddress(
  remoteAddress: string | null | undefined,
  trustedProxies?: TrustedProxyMatcher,
): boolean {
  if (!remoteAddress) return false;
  const host = remoteAddress.includes(":") && remoteAddress.includes(".")
    ? remoteAddress.slice(remoteAddress.lastIndexOf(":") + 1)
    : remoteAddress;
  if (host === "127.0.0.1" || host === "::1" || host === "localhost") return true;
  if (remoteAddress === "::ffff:127.0.0.1") return true;
  if (trustedProxies?.isTrusted(remoteAddress)) return true;
  return false;
}

export function resolveSecureCookie(mode: SecureCookieMode, req: SecureCookieRequest): boolean {
  if (mode === "true") return true;
  if (mode === "false") return false;
  if (req.encrypted) return true;
  if (!isTrustedProxyAddress(req.remoteAddress ?? null, req.trustedProxies)) return false;
  const forwarded = req.forwardedProto?.split(",")[0]?.trim().toLowerCase();
  return forwarded === "https";
}

export const HLS_COOKIE_NAME = "bootleague_hls";
export const SESSION_COOKIE_NAME = "bootleague_session";
export const SESSION_COOKIE_TOKEN_PREFIX_LEN = 16;

export type HlsCookieSigner = {
  issue(nowMs: number, ttlSec: number, deviceId: string): string;
  verify(cookieHeader: string | undefined, nowMs: number): HlsVerifyResult;
  shouldRenew(cookieHeader: string | undefined, nowMs: number, ttlSec: number): boolean;
  readDeviceId(cookieHeader: string | undefined): string | null;
};

export type HlsVerifyResult =
  | { ok: true; deviceId: string; exp: number }
  | { ok: false };

export type SessionCookieVerifyResult =
  | { ok: true; deviceId: string; tokenHashPrefix: string; exp: number }
  | { ok: false };

export type SessionCookieSigner = {
  issue(nowMs: number, ttlSec: number, deviceId: string, tokenHash: string): string;
  verify(cookieHeader: string | undefined, nowMs: number): SessionCookieVerifyResult;
  shouldRenew(cookieHeader: string | undefined, nowMs: number, ttlSec: number): boolean;
  hasCookie(cookieHeader: string | undefined): boolean;
};

export function queryCarriesToken(url: URL): boolean {
  for (const key of url.searchParams.keys()) {
    if (QUERY_KEYS.has(key.toLowerCase())) return true;
  }
  return false;
}

export function createHlsCookieSigner(secret: Buffer): HlsCookieSigner {
  function sign(payloadB64: string): string {
    return createHmac("sha256", secret).update(payloadB64).digest("base64url");
  }

  function parseCookie(cookieHeader: string | undefined): HlsVerifyResult {
    const raw = readCookie(cookieHeader, HLS_COOKIE_NAME);
    if (!raw) return { ok: false };
    const dot = raw.indexOf(".");
    if (dot <= 0 || dot !== raw.lastIndexOf(".")) return { ok: false };
    const payload = raw.slice(0, dot);
    const signature = raw.slice(dot + 1);
    if (!signature) return { ok: false };
    const expected = sign(payload);
    if (!safeEqual(signature, expected)) return { ok: false };
    try {
      const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as {
        exp?: unknown;
        did?: unknown;
      };
      if (typeof parsed.exp !== "number" || !Number.isFinite(parsed.exp)) return { ok: false };
      if (typeof parsed.did !== "string" || !parsed.did) return { ok: false };
      return { ok: true, deviceId: parsed.did, exp: parsed.exp };
    } catch {
      return { ok: false };
    }
  }

  return {
    issue(nowMs, ttlSec, deviceId) {
      const payload = Buffer.from(
        JSON.stringify({ exp: nowMs + ttlSec * 1_000, did: deviceId }),
        "utf8",
      ).toString("base64url");
      return `${payload}.${sign(payload)}`;
    },

    verify(cookieHeader, nowMs) {
      const parsed = parseCookie(cookieHeader);
      if (!parsed.ok) return { ok: false };
      if (parsed.exp <= nowMs) return { ok: false };
      return parsed;
    },

    shouldRenew(cookieHeader, nowMs, ttlSec) {
      const parsed = parseCookie(cookieHeader);
      if (!parsed.ok) return true;
      if (parsed.exp <= nowMs) return true;
      const halfTtlMs = (ttlSec * 1_000) / 2;
      return parsed.exp - nowMs < halfTtlMs;
    },

    readDeviceId(cookieHeader) {
      const parsed = parseCookie(cookieHeader);
      return parsed.ok ? parsed.deviceId : null;
    },
  };
}

export function createSessionCookieSigner(secret: Buffer): SessionCookieSigner {
  function sign(payloadB64: string): string {
    return createHmac("sha256", secret).update(payloadB64).digest("base64url");
  }

  function parseCookie(cookieHeader: string | undefined): SessionCookieVerifyResult {
    const raw = readCookie(cookieHeader, SESSION_COOKIE_NAME);
    if (!raw) return { ok: false };
    const dot = raw.indexOf(".");
    if (dot <= 0 || dot !== raw.lastIndexOf(".")) return { ok: false };
    const payload = raw.slice(0, dot);
    const signature = raw.slice(dot + 1);
    if (!signature) return { ok: false };
    const expected = sign(payload);
    if (!safeEqual(signature, expected)) return { ok: false };
    try {
      const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as {
        v?: unknown;
        exp?: unknown;
        did?: unknown;
        th?: unknown;
      };
      if (parsed.v !== 1) return { ok: false };
      if (typeof parsed.exp !== "number" || !Number.isFinite(parsed.exp)) return { ok: false };
      if (typeof parsed.did !== "string" || !parsed.did) return { ok: false };
      if (
        typeof parsed.th !== "string" ||
        parsed.th.length !== SESSION_COOKIE_TOKEN_PREFIX_LEN ||
        !/^[0-9a-f]+$/i.test(parsed.th)
      ) {
        return { ok: false };
      }
      return { ok: true, deviceId: parsed.did, tokenHashPrefix: parsed.th, exp: parsed.exp };
    } catch {
      return { ok: false };
    }
  }

  return {
    issue(nowMs, ttlSec, deviceId, tokenHash) {
      const th = tokenHash.slice(0, SESSION_COOKIE_TOKEN_PREFIX_LEN);
      const payload = Buffer.from(
        JSON.stringify({ v: 1, exp: nowMs + ttlSec * 1_000, did: deviceId, th }),
        "utf8",
      ).toString("base64url");
      return `${payload}.${sign(payload)}`;
    },

    verify(cookieHeader, nowMs) {
      const parsed = parseCookie(cookieHeader);
      if (!parsed.ok) return { ok: false };
      if (parsed.exp <= nowMs) return { ok: false };
      return parsed;
    },

    shouldRenew(cookieHeader, nowMs, ttlSec) {
      const parsed = parseCookie(cookieHeader);
      if (!parsed.ok) return false;
      if (parsed.exp <= nowMs) return false;
      const halfTtlMs = (ttlSec * 1_000) / 2;
      return parsed.exp - nowMs < halfTtlMs;
    },

    hasCookie(cookieHeader) {
      return Boolean(readCookie(cookieHeader, SESSION_COOKIE_NAME));
    },
  };
}

export function tokenHashMatchesPrefix(fullHash: string, prefix: string): boolean {
  if (prefix.length !== SESSION_COOKIE_TOKEN_PREFIX_LEN || fullHash.length < SESSION_COOKIE_TOKEN_PREFIX_LEN) {
    return false;
  }
  return safeEqual(fullHash.slice(0, SESSION_COOKIE_TOKEN_PREFIX_LEN), prefix);
}

export function formatHlsSetCookie(value: string, opts: { maxAge: number; secure: boolean }): string {
  const parts = [
    `${HLS_COOKIE_NAME}=${value}`,
    "HttpOnly",
    "SameSite=Lax",
    "Path=/v1/hls/",
    `Max-Age=${Math.max(0, Math.floor(opts.maxAge))}`,
  ];
  if (opts.secure) parts.push("Secure");
  return parts.join("; ");
}

export function clearHlsSetCookie(secure: boolean): string {
  return formatHlsSetCookie("", { maxAge: 0, secure });
}

export function formatSessionSetCookie(value: string, opts: { maxAge: number; secure: boolean }): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=${value}`,
    "HttpOnly",
    "SameSite=Lax",
    "Path=/",
    `Max-Age=${Math.max(0, Math.floor(opts.maxAge))}`,
  ];
  if (opts.secure) parts.push("Secure");
  return parts.join("; ");
}

export function clearSessionSetCookie(secure: boolean): string {
  return formatSessionSetCookie("", { maxAge: 0, secure });
}

export type CsrfCheckResult =
  | { ok: true }
  | { ok: false; reason: string };

/**
 * Validación CSRF fail-closed mediante Origin y Sec-Fetch-Site para peticiones mutantes
 * autenticadas por cookie o que establecen/cierran sesión por cookie.
 * - Rechaza cualquier Sec-Fetch-Site presente distinto de "same-origin".
 * - Exige al menos Origin (válido y coincidente con el origen real del servidor) o
 *   Sec-Fetch-Site: same-origin.
 * - Si el peer es un proxy confiable (TRUSTED_PROXY_IPS o loopback en listener admin),
 *   respeta X-Forwarded-Proto y X-Forwarded-Host para determinar el origen esperado.
 */
export function validateCsrfRequest(
  req: IncomingMessage,
  opts: {
    trustedProxies?: TrustedProxyMatcher;
    allowLoopbackProxy?: boolean;
    allowedOrigins?: readonly string[];
  } = {},
): CsrfCheckResult {
  const rawFetchSite = firstHeaderValue(req.headers["sec-fetch-site"]);
  const fetchSite = rawFetchSite?.trim().toLowerCase() ?? "";
  if (fetchSite && fetchSite !== "same-origin") {
    return { ok: false, reason: "sec_fetch_site_rejected" };
  }

  const rawOrigin = firstHeaderValue(req.headers.origin);
  if (rawOrigin !== null) {
    const trimmedOrigin = rawOrigin.trim();
    if (!trimmedOrigin || trimmedOrigin.toLowerCase() === "null") {
      return { ok: false, reason: "origin_null" };
    }
    let parsedOrigin: URL;
    try {
      parsedOrigin = new URL(trimmedOrigin);
    } catch {
      return { ok: false, reason: "origin_invalid" };
    }
    if (parsedOrigin.origin !== trimmedOrigin) {
      return { ok: false, reason: "origin_invalid" };
    }
    if (opts.allowedOrigins?.includes(parsedOrigin.origin)) {
      return { ok: true };
    }
    const expected = expectedRequestOrigin(req, opts);
    if (!expected || parsedOrigin.origin !== expected) {
      return { ok: false, reason: "origin_mismatch" };
    }
    return { ok: true };
  }

  // Sin Origin: solo aceptar si el navegador afirmó explícitamente Sec-Fetch-Site: same-origin.
  if (fetchSite === "same-origin") {
    return { ok: true };
  }
  return { ok: false, reason: "missing_csrf_headers" };
}

function expectedRequestOrigin(
  req: IncomingMessage,
  opts: { trustedProxies?: TrustedProxyMatcher; allowLoopbackProxy?: boolean },
): string | null {
  const remote = req.socket.remoteAddress ?? null;
  const trustedPeer = opts.allowLoopbackProxy
    ? isTrustedProxyAddress(remote, opts.trustedProxies)
    : Boolean(opts.trustedProxies?.isTrusted(remote));

  let rawHost: string;
  if (trustedPeer && req.headers["x-forwarded-host"] !== undefined) {
    const rawXfh = req.headers["x-forwarded-host"];
    if (Array.isArray(rawXfh) || rawXfh.includes(",")) {
      return null;
    }
    rawHost = rawXfh.trim();
  } else {
    const hostHeader = req.headers.host;
    if (Array.isArray(hostHeader)) return null;
    rawHost = hostHeader?.trim() ?? "";
  }
  if (!rawHost || /[\s/\\@]/.test(rawHost)) return null;

  const forwardedProto = trustedPeer
    ? firstHeaderValue(req.headers["x-forwarded-proto"])?.split(",")[0]?.trim().toLowerCase()
    : undefined;
  let proto: "http" | "https";
  if (forwardedProto === "https" || forwardedProto === "http") {
    proto = forwardedProto;
  } else {
    proto = (req.socket as { encrypted?: boolean }).encrypted ? "https" : "http";
  }

  try {
    return new URL(`${proto}://${rawHost}`).origin;
  } catch {
    return null;
  }
}

function firstHeaderValue(value: string | string[] | undefined): string | null {
  if (Array.isArray(value)) return value[0] ?? null;
  return value ?? null;
}

function readCookie(header: string | undefined, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    if (key === name) return part.slice(eq + 1).trim();
  }
  return null;
}

function safeEqual(presented: string, expected: string): boolean {
  const left = Buffer.from(presented);
  const right = Buffer.from(expected);
  if (left.length !== right.length) {
    timingSafeEqual(right, right);
    return false;
  }
  return timingSafeEqual(left, right);
}
