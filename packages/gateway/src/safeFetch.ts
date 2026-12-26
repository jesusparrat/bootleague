import dns from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import type { Readable } from "node:stream";

export const DEFAULT_TIMEOUT_MS = 10_000;
export const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;
export const DEFAULT_MAX_REDIRECTS = 3;

export type SafeFetchErrorCode =
  | "invalid_url"
  | "protocol_not_allowed"
  | "credentials_not_allowed"
  | "dns_failed"
  | "ip_blocked"
  | "too_many_redirects"
  | "invalid_redirect"
  | "timeout"
  | "response_too_large"
  | "http_error"
  | "network_error";

export class SafeFetchError extends Error {
  readonly code: SafeFetchErrorCode;
  readonly status?: number;

  constructor(code: SafeFetchErrorCode, message: string, status?: number) {
    super(message);
    this.name = "SafeFetchError";
    this.code = code;
    if (status !== undefined) this.status = status;
  }
}

export type ResolvedAddress = {
  address: string;
  family: 4 | 6;
};

export type SafeFetchResolver = (hostname: string) => Promise<ResolvedAddress[]>;

export type SafeFetchTransportRequest = {
  url: URL;
  pinned: ResolvedAddress;
  headers: Record<string, string>;
  signal: AbortSignal;
};

export type SafeFetchTransportResponse = {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Readable;
};

export type SafeFetchTransport = (
  request: SafeFetchTransportRequest,
) => Promise<SafeFetchTransportResponse>;

export type SafeFetchOptions = {
  allowHttp?: boolean;
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  resolver?: SafeFetchResolver;
  transport?: SafeFetchTransport;
};

export type SafeFetchResult = {
  url: string;
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
  bytes: number;
};

export type SafeFetchBytesResult = {
  url: string;
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
  bytes: number;
};

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/**
 * Descarga texto de una URL remota evitando SSRF, DNS rebinding, redirecciones
 * a rangos internos, respuestas desmedidas y peticiones colgadas.
 */
export async function safeFetchText(
  urlString: string,
  options: SafeFetchOptions = {},
): Promise<SafeFetchResult> {
  const result = await safeFetchBytes(urlString, options);
  return {
    url: result.url,
    status: result.status,
    headers: result.headers,
    body: result.body.toString("utf8"),
    bytes: result.bytes,
  };
}

/**
 * Descarga bytes binarios de una URL remota evitando SSRF, DNS rebinding,
 * redirecciones a rangos internos, respuestas desmedidas y peticiones colgadas.
 */
export async function safeFetchBytes(
  urlString: string,
  options: SafeFetchOptions = {},
): Promise<SafeFetchBytesResult> {
  const allowHttp = options.allowHttp ?? false;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const maxRedirects = options.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
  const resolver = options.resolver ?? defaultResolver;
  const transport = options.transport ?? defaultTransport;

  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new SafeFetchError("invalid_url", "El timeout debe ser un número positivo.");
  }
  if (!Number.isInteger(maxBytes) || maxBytes <= 0) {
    throw new SafeFetchError("invalid_url", "El límite de bytes debe ser un entero positivo.");
  }
  if (!Number.isInteger(maxRedirects) || maxRedirects < 0) {
    throw new SafeFetchError("invalid_url", "El máximo de redirecciones no puede ser negativo.");
  }

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new SafeFetchError("timeout", `Tiempo de espera agotado (${timeoutMs} ms).`));
  }, timeoutMs);

  const onOuterAbort = () => {
    controller.abort(options.signal?.reason);
  };
  if (options.signal) {
    if (options.signal.aborted) {
      controller.abort(options.signal.reason);
    } else {
      options.signal.addEventListener("abort", onOuterAbort, { once: true });
    }
  }

  try {
    let currentUrl = parseAndValidateUrl(urlString, allowHttp);
    let redirects = 0;

    while (true) {
      throwIfAborted(controller.signal, timedOut, timeoutMs);
      const pinned = await resolveAndPinHost(
        currentUrl.hostname,
        resolver,
        controller.signal,
        timedOut,
        timeoutMs,
      );
      throwIfAborted(controller.signal, timedOut, timeoutMs);

      const response = await executeTransport(
        transport,
        {
          url: currentUrl,
          pinned,
          headers: {
            "user-agent": "BootLeague-Gateway/1.0",
            ...options.headers,
          },
          signal: controller.signal,
        },
        timedOut,
        timeoutMs,
      );

      if (REDIRECT_STATUSES.has(response.status)) {
        response.body.destroy();
        if (redirects >= maxRedirects) {
          throw new SafeFetchError(
            "too_many_redirects",
            `Demasiadas redirecciones (máximo ${maxRedirects}).`,
            response.status,
          );
        }
        const location = firstHeaderValue(response.headers, "location");
        if (!location) {
          throw new SafeFetchError(
            "invalid_redirect",
            "La respuesta de redirección no incluye cabecera Location.",
            response.status,
          );
        }
        try {
          currentUrl = parseAndValidateUrl(new URL(location, currentUrl).toString(), allowHttp);
        } catch (error) {
          if (error instanceof SafeFetchError) throw error;
          throw new SafeFetchError("invalid_redirect", "La URL de redirección no es válida.");
        }
        redirects += 1;
        continue;
      }

      if (response.status < 200 || response.status >= 300) {
        response.body.destroy();
        throw new SafeFetchError(
          "http_error",
          `El servidor remoto respondió con estado HTTP ${response.status}.`,
          response.status,
        );
      }

      const contentLengthHeader = firstHeaderValue(response.headers, "content-length");
      if (contentLengthHeader !== undefined) {
        const parsedLength = Number.parseInt(contentLengthHeader, 10);
        if (Number.isFinite(parsedLength) && parsedLength > maxBytes) {
          response.body.destroy();
          throw new SafeFetchError(
            "response_too_large",
            `La respuesta supera el límite de ${maxBytes} bytes.`,
          );
        }
      }

      const { body, bytes } = await readStreamWithLimit(
        response.body,
        maxBytes,
        controller.signal,
        timedOut,
        timeoutMs,
      );

      return {
        url: currentUrl.toString(),
        status: response.status,
        headers: response.headers,
        body,
        bytes,
      };
    }
  } finally {
    clearTimeout(timer);
    if (options.signal) {
      options.signal.removeEventListener("abort", onOuterAbort);
    }
  }
}

export function isBlockedIp(rawAddress: string): boolean {
  const cleaned = stripIpv6Zone(stripBrackets(rawAddress.trim()));
  const version = net.isIP(cleaned);
  if (version === 4) return isBlockedIpv4(cleaned);
  if (version === 6) return isBlockedIpv6(cleaned);
  return true;
}

function stripBrackets(host: string): string {
  if (host.startsWith("[") && host.endsWith("]")) {
    return host.slice(1, -1);
  }
  return host;
}

function stripIpv6Zone(address: string): string {
  const index = address.indexOf("%");
  return index === -1 ? address : address.slice(0, index);
}

function parseIpv4Octets(address: string): [number, number, number, number] | null {
  const parts = address.split(".");
  if (parts.length !== 4) return null;
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const value = Number.parseInt(part, 10);
    if (value < 0 || value > 255) return null;
    octets.push(value);
  }
  return octets as [number, number, number, number];
}

function isBlockedIpv4(address: string): boolean {
  const octets = parseIpv4Octets(address);
  if (!octets) return true;
  const [a, b, c] = octets;

  // 0.0.0.0/8 (unspecified / current network)
  if (a === 0) return true;
  // 10.0.0.0/8 (RFC1918 private)
  if (a === 10) return true;
  // 100.64.0.0/10 (CGNAT)
  if (a === 100 && b >= 64 && b <= 127) return true;
  // 127.0.0.0/8 (loopback)
  if (a === 127) return true;
  // 169.254.0.0/16 (link-local / cloud metadata)
  if (a === 169 && b === 254) return true;
  // 172.16.0.0/12 (RFC1918 private)
  if (a === 172 && b >= 16 && b <= 31) return true;
  // 192.0.0.0/24 (IETF protocol assignments)
  if (a === 192 && b === 0 && c === 0) return true;
  // 192.0.2.0/24 (TEST-NET-1)
  if (a === 192 && b === 0 && c === 2) return true;
  // 192.168.0.0/16 (RFC1918 private)
  if (a === 192 && b === 168) return true;
  // 198.18.0.0/15 (benchmarking)
  if (a === 198 && (b === 18 || b === 19)) return true;
  // 198.51.100.0/24 (TEST-NET-2)
  if (a === 198 && b === 51 && c === 100) return true;
  // 203.0.113.0/24 (TEST-NET-3)
  if (a === 203 && b === 0 && c === 113) return true;
  // 224.0.0.0/4 (multicast) and 240.0.0.0/4 (reserved / broadcast)
  if (a >= 224) return true;

  return false;
}

function expandIpv6(address: string): number[] | null {
  const withoutZone = stripIpv6Zone(address);
  let normalized = withoutZone;

  const lastColon = withoutZone.lastIndexOf(":");
  if (lastColon !== -1 && withoutZone.slice(lastColon + 1).includes(".")) {
    const ipv4 = parseIpv4Octets(withoutZone.slice(lastColon + 1));
    if (!ipv4) return null;
    const high = ((ipv4[0] << 8) | ipv4[1]).toString(16);
    const low = ((ipv4[2] << 8) | ipv4[3]).toString(16);
    normalized = `${withoutZone.slice(0, lastColon + 1)}${high}:${low}`;
  }

  const halves = normalized.split("::");
  if (halves.length > 2) return null;

  const left = halves[0] ? halves[0].split(":").filter(Boolean) : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":").filter(Boolean) : [];

  if (halves.length === 1 && left.length !== 8) return null;
  const missing = 8 - left.length - right.length;
  if (halves.length === 2 && missing < 0) return null;

  const hexParts = halves.length === 2
    ? [...left, ...Array<string>(missing).fill("0"), ...right]
    : left;

  if (hexParts.length !== 8) return null;
  const groups: number[] = [];
  for (const part of hexParts) {
    if (!/^[0-9a-fA-F]{1,4}$/.test(part)) return null;
    groups.push(Number.parseInt(part, 16));
  }
  return groups;
}

function embeddedIpv4FromGroups(g: number[]): string {
  const a = (g[6] >> 8) & 0xff;
  const b = g[6] & 0xff;
  const c = (g[7] >> 8) & 0xff;
  const d = g[7] & 0xff;
  return `${a}.${b}.${c}.${d}`;
}

function isBlockedIpv6(address: string): boolean {
  const g = expandIpv6(address);
  if (!g) return true;

  const allZeroPrefix = g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0;
  // ::/128 (unspecified)
  if (allZeroPrefix && g[5] === 0 && g[6] === 0 && g[7] === 0) return true;
  // ::1/128 (loopback)
  if (allZeroPrefix && g[5] === 0 && g[6] === 0 && g[7] === 1) return true;
  // ::ffff:0:0/96 (IPv4-mapped IPv6)
  if (allZeroPrefix && g[5] === 0xffff) {
    return isBlockedIpv4(embeddedIpv4FromGroups(g));
  }
  // ::ffff:0:0:0/96 (SIIT IPv4-translated, RFC 2765)
  if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0xffff && g[5] === 0) {
    return true;
  }
  // ::/96 (IPv4-compatible IPv6, deprecated)
  if (allZeroPrefix && g[5] === 0) return true;
  // 100::/64 (Discard-Only, RFC 6666)
  if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true;
  // 64:ff9b::/96 (NAT64 well-known prefix)
  if (g[0] === 0x0064 && g[1] === 0xff9b && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0) {
    return isBlockedIpv4(embeddedIpv4FromGroups(g));
  }
  // 64:ff9b:1::/48 (NAT64 local-use prefix)
  if (g[0] === 0x0064 && g[1] === 0xff9b && g[2] === 0x0001) return true;
  // 2001::/32 (Teredo, RFC 4380)
  if (g[0] === 0x2001 && g[1] === 0x0000) return true;
  // 2001:db8::/32 (documentation)
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true;
  // 2002::/16 (6to4, RFC 3056 / RFC 7526, bloqueado completo incluida IPv4 embebida)
  if (g[0] === 0x2002) {
    const embedded = `${(g[1] >> 8) & 0xff}.${g[1] & 0xff}.${(g[2] >> 8) & 0xff}.${g[2] & 0xff}`;
    return isBlockedIpv4(embedded) || true;
  }
  // fc00::/7 (unique local / private)
  if ((g[0] & 0xfe00) === 0xfc00) return true;
  // fe80::/10 (link-local)
  if ((g[0] & 0xffc0) === 0xfe80) return true;
  // fec0::/10 (site-local deprecated, RFC 3879)
  if ((g[0] & 0xffc0) === 0xfec0) return true;
  // ff00::/8 (multicast)
  if ((g[0] & 0xff00) === 0xff00) return true;

  return false;
}

function parseAndValidateUrl(raw: string, allowHttp: boolean): URL {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new SafeFetchError("invalid_url", "La URL no es válida.");
  }

  if (parsed.username !== "" || parsed.password !== "") {
    throw new SafeFetchError("credentials_not_allowed", "No se permiten credenciales en la URL.");
  }

  const allowed = parsed.protocol === "https:" || (allowHttp && parsed.protocol === "http:");
  if (!allowed) {
    throw new SafeFetchError(
      "protocol_not_allowed",
      `Protocolo no permitido: ${parsed.protocol}`,
    );
  }

  if (!parsed.hostname) {
    throw new SafeFetchError("invalid_url", "La URL no contiene un hostname válido.");
  }

  return parsed;
}

async function defaultResolver(hostname: string): Promise<ResolvedAddress[]> {
  const results = await dns.lookup(hostname, { all: true, verbatim: true });
  return results.map((entry) => ({
    address: entry.address,
    family: entry.family === 6 ? 6 : 4,
  }));
}

async function awaitWithAbortSignal<T>(
  promise: Promise<T>,
  signal: AbortSignal,
  timedOut: boolean,
  timeoutMs: number,
): Promise<T> {
  throwIfAborted(signal, timedOut, timeoutMs);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      cleanup();
      try {
        throwIfAborted(signal, timedOut, timeoutMs);
      } catch (error) {
        reject(error);
      }
    };
    const cleanup = () => {
      signal.removeEventListener("abort", onAbort);
    };
    promise.then(
      (value) => {
        cleanup();
        resolve(value);
      },
      (error) => {
        cleanup();
        reject(error);
      },
    );
    signal.addEventListener("abort", onAbort);
  });
}

async function resolveAndPinHost(
  hostname: string,
  resolver: SafeFetchResolver,
  signal: AbortSignal,
  timedOut: boolean,
  timeoutMs: number,
): Promise<ResolvedAddress> {
  const host = stripIpv6Zone(stripBrackets(hostname));
  const literalVersion = net.isIP(host);
  if (literalVersion === 4 || literalVersion === 6) {
    if (isBlockedIp(host)) {
      throw new SafeFetchError("ip_blocked", `Dirección IP no permitida: ${host}`);
    }
    return { address: host, family: literalVersion };
  }

  let addresses: ResolvedAddress[];
  try {
    addresses = await awaitWithAbortSignal(resolver(host), signal, timedOut, timeoutMs);
  } catch (error) {
    if (error instanceof SafeFetchError) throw error;
    throw new SafeFetchError("dns_failed", `No se pudo resolver el host: ${host}`);
  }

  if (!addresses.length) {
    throw new SafeFetchError("dns_failed", `El host no devolvió direcciones IP: ${host}`);
  }

  for (const entry of addresses) {
    if (isBlockedIp(entry.address)) {
      throw new SafeFetchError(
        "ip_blocked",
        `El host ${host} resuelve a una IP no pública bloqueada.`,
      );
    }
  }

  return addresses.find((entry) => entry.family === 4) ?? addresses[0];
}

function createPinnedLookup(pinned: ResolvedAddress): typeof import("node:dns").lookup {
  const lookup = (
    _hostname: string,
    optsOrCb: unknown,
    maybeCb?: unknown,
  ): void => {
    const cb = (typeof optsOrCb === "function" ? optsOrCb : maybeCb) as (
      err: NodeJS.ErrnoException | null,
      addressOrList: string | ResolvedAddress[],
      family?: number,
    ) => void;
    const opts = typeof optsOrCb === "object" && optsOrCb !== null
      ? optsOrCb as { all?: boolean }
      : undefined;
    if (opts?.all) {
      cb(null, [{ address: pinned.address, family: pinned.family }]);
      return;
    }
    cb(null, pinned.address, pinned.family);
  };
  return lookup as typeof import("node:dns").lookup;
}

async function defaultTransport(
  request: SafeFetchTransportRequest,
): Promise<SafeFetchTransportResponse> {
  const { url, pinned, headers, signal } = request;
  const isHttps = url.protocol === "https:";
  const client = isHttps ? https : http;
  const servername = isHttps ? stripBrackets(url.hostname) : undefined;

  return new Promise<SafeFetchTransportResponse>((resolve, reject) => {
    const req = client.request(
      url,
      {
        method: "GET",
        headers,
        signal,
        lookup: createPinnedLookup(pinned),
        ...(isHttps && net.isIP(servername ?? "") === 0 ? { servername } : {}),
      },
      (res) => {
        resolve({
          status: res.statusCode ?? 0,
          headers: res.headers,
          body: res,
        });
      },
    );
    req.on("error", reject);
    req.end();
  });
}

async function executeTransport(
  transport: SafeFetchTransport,
  request: SafeFetchTransportRequest,
  timedOut: boolean,
  timeoutMs: number,
): Promise<SafeFetchTransportResponse> {
  try {
    return await transport(request);
  } catch (error) {
    if (error instanceof SafeFetchError) throw error;
    if (request.signal.aborted) {
      if (request.signal.reason instanceof SafeFetchError) throw request.signal.reason;
      if (timedOut) {
        throw new SafeFetchError("timeout", `Tiempo de espera agotado (${timeoutMs} ms).`);
      }
      throw new SafeFetchError("network_error", "Petición cancelada.");
    }
    const message = error instanceof Error ? error.message : "Error de red.";
    throw new SafeFetchError("network_error", message);
  }
}

function firstHeaderValue(
  headers: Record<string, string | string[] | undefined>,
  name: string,
): string | undefined {
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== name) continue;
    if (Array.isArray(value)) return value[0];
    return value;
  }
  return undefined;
}

function throwIfAborted(signal: AbortSignal, timedOut: boolean, timeoutMs: number): void {
  if (!signal.aborted) return;
  if (signal.reason instanceof SafeFetchError) throw signal.reason;
  if (timedOut) {
    throw new SafeFetchError("timeout", `Tiempo de espera agotado (${timeoutMs} ms).`);
  }
  throw new SafeFetchError("network_error", "Petición cancelada.");
}

async function readStreamWithLimit(
  stream: Readable,
  maxBytes: number,
  signal: AbortSignal,
  timedOut: boolean,
  timeoutMs: number,
): Promise<{ body: Buffer; bytes: number }> {
  return new Promise<{ body: Buffer; bytes: number }>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    const cleanup = () => {
      signal.removeEventListener("abort", onAbort);
      stream.removeListener("data", onData);
      stream.removeListener("end", onEnd);
      stream.removeListener("error", onError);
    };

    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (!stream.destroyed) stream.destroy();
      reject(error);
    };

    const onAbort = () => {
      if (signal.reason instanceof SafeFetchError) {
        fail(signal.reason);
      } else if (timedOut) {
        fail(new SafeFetchError("timeout", `Tiempo de espera agotado (${timeoutMs} ms).`));
      } else {
        fail(new SafeFetchError("network_error", "Petición cancelada."));
      }
    };

    const onData = (chunk: Buffer | string) => {
      const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      total += buf.byteLength;
      if (total > maxBytes) {
        fail(
          new SafeFetchError(
            "response_too_large",
            `La respuesta supera el límite de ${maxBytes} bytes.`,
          ),
        );
        return;
      }
      chunks.push(buf);
    };

    const onEnd = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({
        body: Buffer.concat(chunks),
        bytes: total,
      });
    };

    const onError = (error: Error) => {
      if (signal.aborted) {
        onAbort();
        return;
      }
      fail(new SafeFetchError("network_error", error.message));
    };

    if (signal.aborted) {
      onAbort();
      return;
    }

    signal.addEventListener("abort", onAbort, { once: true });
    stream.on("data", onData);
    stream.on("end", onEnd);
    stream.on("error", onError);
  });
}
