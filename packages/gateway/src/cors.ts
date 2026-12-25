import type { IncomingMessage, ServerResponse } from "node:http";

function requestHost(req: IncomingMessage): string {
  const host = typeof req.headers.host === "string" ? req.headers.host : "";
  return host.trim().toLowerCase();
}

export function pairingOriginAllowed(req: IncomingMessage, origins: string[]): boolean {
  const origin = typeof req.headers.origin === "string" ? req.headers.origin : "";
  if (origin === "") return true;
  if (origin === "null") return false;
  if (origins.includes(origin)) return true;

  const host = requestHost(req);
  if (!host) return false;

  let originUrl: URL;
  try {
    originUrl = new URL(origin);
  } catch {
    return false;
  }
  if (originUrl.protocol !== "http:" && originUrl.protocol !== "https:") return false;
  return originUrl.host.toLowerCase() === host;
}

/** Rechaza orígenes presentes y no permitidos antes de leer el cuerpo. */
export function rejectDisallowedPairingOrigin(
  req: IncomingMessage,
  res: ServerResponse,
  origins: string[],
): boolean {
  if (pairingOriginAllowed(req, origins)) return false;
  res.writeHead(403, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(JSON.stringify({ error: "Origen no permitido." }));
  return true;
}

export function isApplicationJsonContentType(value: string | string[] | undefined): boolean {
  const raw = Array.isArray(value) ? value[0] : value;
  if (!raw || typeof raw !== "string") return false;
  const mediaType = raw.split(";")[0]?.trim().toLowerCase() ?? "";
  return mediaType === "application/json";
}

/** Devuelve true si la petición ya quedó respondida. Nunca escribe `*`. */
export function applyCors(req: IncomingMessage, res: ServerResponse, origins: string[]): boolean {
  const origin = typeof req.headers.origin === "string" ? req.headers.origin : "";
  const allowed = origin !== "" && origins.includes(origin);
  if (allowed) {
    res.setHeader("access-control-allow-origin", origin);
    res.setHeader("access-control-allow-credentials", "true");
    res.setHeader("vary", "Origin");
    res.setHeader("access-control-allow-headers", "Authorization, Content-Type");
    res.setHeader("access-control-allow-methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
    res.setHeader("access-control-expose-headers", "X-BootLeague-Upstream-Reason");
    res.setHeader("access-control-max-age", "600");
  }
  if (req.method === "OPTIONS") {
    res.writeHead(allowed || origin === "" ? 204 : 403);
    res.end();
    return true;
  }
  return false;
}
