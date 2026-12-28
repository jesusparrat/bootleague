import { createHmac, timingSafeEqual } from "node:crypto";
import type { SecureCookieMode } from "./config.ts";
import type { TrustedProxyMatcher } from "./trustedProxy.ts";

const QUERY_KEYS = new Set(["token", "access_token", "api_key", "apikey"]);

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

export type HlsCookieSigner = {
  issue(nowMs: number, ttlSec: number, deviceId: string): string;
  verify(cookieHeader: string | undefined, nowMs: number): HlsVerifyResult;
  shouldRenew(cookieHeader: string | undefined, nowMs: number, ttlSec: number): boolean;
  readDeviceId(cookieHeader: string | undefined): string | null;
};

export type HlsVerifyResult =
  | { ok: true; deviceId: string; exp: number }
  | { ok: false };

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