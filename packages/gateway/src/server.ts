import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import {
  addChannel,
  addEvent,
  addSource,
  CatalogError,
  importM3u,
  removeChannel,
  removeEvent,
  removeSource,
  reorderSources,
  replaceEventsBySource,
  updateChannel,
  updateSource,
  type Catalog,
} from "@bootlyga/domain";
import {
  checkAuth,
  clearHlsSetCookie,
  createHlsCookieSigner,
  formatHlsSetCookie,
  queryCarriesToken,
} from "./auth.ts";
import { createCatalogStore, type CatalogStore } from "./catalogStore.ts";
import type { Config } from "./config.ts";
import { applyCors } from "./cors.ts";
import { createEngine, type Engine, type EngineResponse } from "./engine.ts";
import { HttpError, type UpstreamReason } from "./errors.ts";
import { createHealthTracker, type HealthTracker, type HealthTrackerOptions } from "./healthTracker.ts";
import { rewritePlaylist } from "./hls.ts";
import { log } from "./log.ts";
import { isSafeMediaPath, isUuid } from "./paths.ts";
import { createPairingManager, type PairingManager, type PairingOptions } from "./pairing.ts";
import {
  filterEvents,
  parseAddSource,
  parseEventInput,
  parseImportEvents,
  parseReorderSources,
  parseReportHealth,
  parseUpdateChannel,
  parseUpdateSource,
  validateM3uImport,
} from "./payloads.ts";
import { createSessions, type SessionManager } from "./sessions.ts";
import { serveStatic } from "./static.ts";

const TOKEN_IN_QUERY = "La clave no se acepta en la query. Usa la cabecera Authorization: Bearer.";

export type AppDeps = {
  engine?: Engine;
  sessions?: SessionManager;
  catalog?: CatalogStore;
  health?: HealthTracker;
  healthOptions?: Omit<HealthTrackerOptions, "catalog" | "clock">;
  pairing?: PairingManager;
  pairingOptions?: Omit<PairingOptions, "token" | "clock">;
};

export type AppServer = Server & {
  shutdown(): Promise<void>;
};

export function createApp(config: Config, deps: AppDeps = {}): AppServer {
  const engine = deps.engine ?? createEngine(config.aceBase);
  const aceOrigin = new URL(config.aceBase).origin;
  const catalog = deps.catalog ?? createCatalogStore(config.catalogPath);
  const health = deps.health ?? createHealthTracker({
    catalog,
    clock: config.clock,
    ...deps.healthOptions,
  });
  const pairing = deps.pairing ?? createPairingManager({
    token: config.token,
    clock: config.clock,
    ...deps.pairingOptions,
  });
  const sessions = deps.sessions ?? createSessions({
    engine,
    clock: config.clock,
    maxSessions: config.maxSessions,
    maxViewers: config.maxViewers,
    ttlMs: config.ttlMs,
    onOpenResult: (aceId, ok) => {
      if (!ok) health.recordOpenOutcome(aceId, false);
    },
  });
  const hlsCookies = createHlsCookieSigner(config.token);
  let probeAt = Number.NEGATIVE_INFINITY;
  let probeValue = { ok: false, version: null as string | null };

  const server = createServer((req, res) => {
    void handle(req, res).catch((error: unknown) => {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      if (error instanceof HttpError) {
        if (error.status === 499) {
          res.destroy();
          return;
        }
        const payload = error.code
          ? { error: error.message, code: error.code }
          : { error: error.message };
        sendJson(
          res,
          error.status,
          payload,
          error.status === 413 ? { connection: "close" } : undefined,
        );
        return;
      }
      if (error instanceof CatalogError) {
        const status = error.code === "duplicate" || error.code === "last_source"
          ? 409
          : error.code === "not_found"
            ? 404
            : 400;
        sendJson(res, status, { error: error.message });
        return;
      }
      log("error", "petición fallida", { message: error instanceof Error ? error.message : "error" });
      sendJson(res, 500, { error: "Error interno." });
    });
  });

  let shuttingDown: Promise<void> | null = null;
  function disposeResources(): Promise<void> {
    if (!shuttingDown) {
      shuttingDown = Promise.all([sessions.dispose(), health.dispose()]).then(() => undefined);
    }
    return shuttingDown;
  }

  server.on("close", () => {
    void disposeResources();
  });

  async function mutateCatalog<T>(
    fn: (current: Catalog) => { catalog: Catalog; value: T },
  ): Promise<T> {
    await health.flush();
    return catalog.change(fn);
  }

  function issueHlsCookie(req: IncomingMessage): string {
    return formatHlsSetCookie(
      hlsCookies.issue(config.clock.now(), config.hlsCookieTtlSec),
      { maxAge: config.hlsCookieTtlSec, secure: useSecureCookie(req, config.secureCookie) },
    );
  }

  function maybeRenewHlsCookie(req: IncomingMessage, res: ServerResponse): void {
    const cookieHeader = headerOne(req.headers.cookie) ?? undefined;
    if (!hlsCookies.shouldRenew(cookieHeader, config.clock.now(), config.hlsCookieTtlSec)) return;
    res.setHeader("set-cookie", issueHlsCookie(req));
  }

  async function engineStatus() {
    const now = config.clock.now();
    if (now - probeAt < 2_000) return probeValue;
    probeValue = await engine.probe();
    probeAt = now;
    return probeValue;
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    security(res);
    const url = new URL(req.url ?? "/", "http://gateway.local");
    if (queryCarriesToken(url)) {
      sendJson(res, 400, { error: TOKEN_IN_QUERY });
      return;
    }
    if (applyCors(req, res, config.corsOrigins)) return;

    if (req.method === "GET" && url.pathname === "/health/live") {
      sendJson(res, 200, { status: "live" });
      return;
    }
    if (req.method === "GET" && (url.pathname === "/health/ready" || url.pathname === "/health")) {
      const engineState = await engineStatus();
      const body = {
        status: engineState.ok ? "ok" : "degraded",
        engine: engineState,
        ts: new Date().toISOString(),
      };
      if (url.pathname === "/health/ready") {
        sendJson(res, engineState.ok ? 200 : 503, body);
        return;
      }
      sendJson(res, 200, body);
      return;
    }

    if (req.method === "POST" && url.pathname === "/v1/pairing/redeem") {
      const body = await readJson(req);
      const clientKey = req.socket.remoteAddress ?? "unknown";
      const result = pairing.redeem(body.code, clientKey);
      if (!result.ok) {
        sendJson(res, result.status, { error: result.error });
        return;
      }
      sendJson(res, 200, { token: result.token });
      return;
    }

    if (url.pathname.startsWith("/v1/")) {
      const auth = checkAuth(req.headers.authorization, config.token);
      const hlsAllowed = !auth.ok
        && isHlsReadRequest(req.method, url.pathname)
        && hlsCookies.verify(headerOne(req.headers.cookie) ?? undefined, config.clock.now());
      if (!auth.ok && !hlsAllowed) {
        sendJson(res, auth.status, { error: auth.error });
        return;
      }
      if (await routeApi(req, res, url)) return;
      sendJson(res, 404, { error: "No existe." });
      return;
    }

    if (req.method === "GET" && config.webRoot) {
      const served = await serveStatic(config.webRoot, url.pathname, res);
      if (served) return;
    }
    sendJson(res, 404, { error: "No existe." });
  }

  async function routeApi(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
    if (req.method === "GET" && url.pathname === "/v1/stats") {
      sendJson(res, 200, sessions.stats());
      return true;
    }
    if (req.method === "POST" && url.pathname === "/v1/pairing") {
      sendJson(res, 201, pairing.issue());
      return true;
    }
    if (req.method === "GET" && url.pathname === "/v1/catalog") {
      sendJson(res, 200, await health.readCatalog());
      return true;
    }
    if (req.method === "POST" && url.pathname === "/v1/channels") {
      const body = await readJson(req);
      const value = await mutateCatalog((current) => {
        const added = addChannel(current, {
          name: stringField(body.name),
          group: optionalString(body.group),
          acestreamId: firstString(body.acestreamId, body.aceId),
          quality: optionalString(body.quality),
          label: optionalString(body.label),
        });
        return { catalog: added.catalog, value: added };
      });
      sendJson(res, 201, value);
      return true;
    }
    if (req.method === "POST" && url.pathname === "/v1/import/m3u") {
      const body = await readJson(req);
      const text = stringField(body.text);
      validateM3uImport(text);
      const value = await mutateCatalog((current) => {
        const imported = importM3u(current, text);
        return { catalog: imported.catalog, value: imported };
      });
      sendJson(res, 200, value);
      return true;
    }
    if (req.method === "POST" && url.pathname === "/v1/sessions") {
      const body = await readJson(req);
      const aceId = firstString(body.aceId, body.acestreamId);
      const session = await sessions.open(aceId);
      res.setHeader("set-cookie", issueHlsCookie(req));
      sendJson(res, 201, session);
      return true;
    }
    if (req.method === "DELETE" && url.pathname === "/v1/hls/auth") {
      res.setHeader("set-cookie", clearHlsSetCookie(useSecureCookie(req, config.secureCookie)));
      sendJson(res, 200, { ok: true });
      return true;
    }

    if (req.method === "GET" && url.pathname === "/v1/events") {
      const current = await health.readCatalog();
      const events = filterEvents(current.events, url.searchParams);
      sendJson(res, 200, { events });
      return true;
    }
    if (req.method === "POST" && url.pathname === "/v1/events") {
      const body = await readJson(req);
      const input = parseEventInput(body);
      const value = await mutateCatalog((current) => {
        const created = addEvent(current, input);
        return { catalog: created.catalog, value: created };
      });
      sendJson(res, 201, value);
      return true;
    }
    if (req.method === "POST" && url.pathname === "/v1/events/import") {
      const body = await readJson(req);
      const input = parseImportEvents(body);
      const value = await mutateCatalog((current) => {
        const imported = replaceEventsBySource(current, input.source, input.events);
        return { catalog: imported.catalog, value: imported };
      });
      sendJson(res, 200, value);
      return true;
    }

    const eventMatch = /^\/v1\/events\/([^/]+)$/.exec(url.pathname);
    if (req.method === "DELETE" && eventMatch?.[1]) {
      const eventId = eventMatch[1];
      if (!isUuid(eventId)) throw new HttpError(400, "Identificador de evento no válido.");
      const value = await mutateCatalog((current) => {
        const next = removeEvent(current, eventId);
        return { catalog: next, value: { catalog: next } };
      });
      sendJson(res, 200, value);
      return true;
    }

    const channelSourcesOrder = /^\/v1\/channels\/([^/]+)\/sources\/order$/.exec(url.pathname);
    if (req.method === "PUT" && channelSourcesOrder?.[1]) {
      const channelId = channelSourcesOrder[1];
      if (!isUuid(channelId)) throw new HttpError(400, "Identificador de canal no válido.");
      const body = await readJson(req);
      const { sourceIds } = parseReorderSources(body);
      const value = await mutateCatalog((current) => {
        const next = reorderSources(current, channelId, sourceIds);
        return { catalog: next, value: { catalog: next } };
      });
      sendJson(res, 200, value);
      return true;
    }

    const channelSources = /^\/v1\/channels\/([^/]+)\/sources$/.exec(url.pathname);
    if (req.method === "POST" && channelSources?.[1]) {
      const channelId = channelSources[1];
      if (!isUuid(channelId)) throw new HttpError(400, "Identificador de canal no válido.");
      const body = await readJson(req);
      const input = parseAddSource(body);
      const value = await mutateCatalog((current) => {
        const added = addSource(current, channelId, input);
        return { catalog: added.catalog, value: added };
      });
      sendJson(res, 201, value);
      return true;
    }

    const channel = /^\/v1\/channels\/([^/]+)$/.exec(url.pathname);
    if (channel?.[1]) {
      const channelId = channel[1];
      if (req.method === "PATCH") {
        if (!isUuid(channelId)) throw new HttpError(400, "Identificador de canal no válido.");
        const body = await readJson(req);
        const patch = parseUpdateChannel(body);
        const value = await mutateCatalog((current) => {
          const updated = updateChannel(current, channelId, patch);
          return { catalog: updated.catalog, value: updated };
        });
        sendJson(res, 200, value);
        return true;
      }
      if (req.method === "DELETE") {
        if (!isUuid(channelId)) throw new HttpError(400, "Identificador de canal no válido.");
        const value = await mutateCatalog((current) => {
          const next = removeChannel(current, channelId);
          return { catalog: next, value: next };
        });
        health.pruneSources(value);
        sendJson(res, 200, value);
        return true;
      }
    }

    const sourceHealth = /^\/v1\/sources\/([^/]+)\/health$/.exec(url.pathname);
    if (req.method === "POST" && sourceHealth?.[1]) {
      const sourceId = sourceHealth[1];
      if (!isUuid(sourceId)) throw new HttpError(400, "Identificador de fuente no válido.");
      const body = await readJson(req);
      const input = parseReportHealth(body);
      const value = await health.reportSource(sourceId, input.ok, input.at);
      sendJson(res, 200, value);
      return true;
    }

    const source = /^\/v1\/sources\/([^/]+)$/.exec(url.pathname);
    if (source?.[1]) {
      const sourceId = source[1];
      if (req.method === "PATCH") {
        if (!isUuid(sourceId)) throw new HttpError(400, "Identificador de fuente no válido.");
        const body = await readJson(req);
        const patch = parseUpdateSource(body);
        const value = await mutateCatalog((current) => {
          const updated = updateSource(current, sourceId, patch);
          return { catalog: updated.catalog, value: updated };
        });
        sendJson(res, 200, value);
        return true;
      }
      if (req.method === "DELETE") {
        if (!isUuid(sourceId)) throw new HttpError(400, "Identificador de fuente no válido.");
        const value = await mutateCatalog((current) => {
          const next = removeSource(current, sourceId);
          return { catalog: next, value: { catalog: next } };
        });
        health.pruneSources(value.catalog);
        sendJson(res, 200, value);
        return true;
      }
    }

    const sessionStat = /^\/v1\/sessions\/([^/]+)\/stat$/.exec(url.pathname);
    if (req.method === "GET" && sessionStat?.[1]) {
      if (!isUuid(sessionStat[1])) throw new HttpError(404, "No hay esa sesión.");
      const session = sessions.get(sessionStat[1]);
      if (!session) throw new HttpError(404, "No hay esa sesión.");
      const statResult = await engine.stat(session.handle);
      maybeRenewHlsCookie(req, res);
      sendJson(res, 200, {
        available: statResult.ok,
        stat: statResult.ok ? statResult.telemetry : null,
        statError: statResult.ok ? null : statResult.reason,
      });
      return true;
    }

    const releaseViewer = /^\/v1\/sessions\/([^/]+)\/viewers\/([^/]+)$/.exec(url.pathname);
    if (req.method === "DELETE" && releaseViewer?.[1] && releaseViewer?.[2]) {
      if (!isUuid(releaseViewer[1]) || !isUuid(releaseViewer[2])) {
        throw new HttpError(404, "No está ese espectador.");
      }
      await sessions.release(releaseViewer[1], releaseViewer[2]);
      sendJson(res, 200, { ok: true });
      return true;
    }

    const forceSession = /^\/v1\/sessions\/([^/]+)$/.exec(url.pathname);
    if (req.method === "DELETE" && forceSession?.[1]) {
      if (!isUuid(forceSession[1])) throw new HttpError(404, "No hay esa sesión.");
      await sessions.forceStop(forceSession[1]);
      sendJson(res, 200, { ok: true });
      return true;
    }

    const manifest = /^\/v1\/hls\/([^/]+)\/index\.m3u8$/.exec(url.pathname);
    if (req.method === "GET" && manifest?.[1]) {
      if (!isUuid(manifest[1])) throw new HttpError(404, "No hay esa sesión.");
      await proxyManifest(req, res, manifest[1]);
      return true;
    }
    const media = /^\/v1\/hls\/([^/]+)\/media$/.exec(url.pathname);
    if (req.method === "GET" && media?.[1]) {
      if (!isUuid(media[1])) throw new HttpError(404, "No hay esa sesión.");
      await proxyMedia(req, res, media[1], url);
      return true;
    }
    return false;
  }

  async function proxyManifest(req: IncomingMessage, res: ServerResponse, sessionId: string) {
    const session = sessions.touch(sessionId);
    if (!session) throw new HttpError(404, "No hay esa sesión.");
    maybeRenewHlsCookie(req, res);
    const gone = clientGone(req, res);
    let upstream: EngineResponse;
    try {
      upstream = await engine.fetch(session.handle.playbackPath, {
        signal: AbortSignal.any([session.controller.signal, gone]),
      });
    } catch (error) {
      if (gone.aborted) return;
      if (!isTransientUpstreamFailure(error)) throw error;
      sendRetryLater(res, upstreamFetchRetryReason(error));
      return;
    }
    let text: string;
    try {
      text = await upstream.text();
    } catch (error) {
      if (gone.aborted) return;
      if (!isTransientUpstreamFailure(error)) throw error;
      sendRetryLater(res, upstreamFetchRetryReason(error));
      return;
    }
    if (upstream.status !== 200 || !text.includes("#EXTM3U")) {
      sendRetryLater(res, manifestRetryReason(upstream.status, text));
      return;
    }
    const rewritten = rewritePlaylist(text, session.sessionId, session.handle.playbackPath, aceOrigin);
    session.allowPlaylists(rewritten.playlists);
    session.allowSegments(rewritten.segments);
    res.writeHead(200, {
      "content-type": "application/vnd.apple.mpegurl",
      "cache-control": "no-store",
    });
    res.end(rewritten.body);
  }

  async function proxyMedia(req: IncomingMessage, res: ServerResponse, sessionId: string, url: URL) {
    const mediaPath = url.searchParams.get("path") ?? "";
    if (!isSafeMediaPath(mediaPath)) throw new HttpError(403, "Ruta no permitida.");
    const session = sessions.touch(sessionId);
    if (!session) throw new HttpError(404, "No hay esa sesión.");
    const normalized = new URL(mediaPath, aceOrigin);
    const normalizedPath = normalized.pathname + normalized.search;
    if (!session.isMediaAllowed(normalizedPath)) throw new HttpError(403, "Ruta no permitida.");

    const gone = clientGone(req, res);
    let upstream: EngineResponse;
    try {
      upstream = await engine.fetch(normalizedPath, {
        signal: AbortSignal.any([session.controller.signal, gone]),
        range: headerOne(req.headers.range),
      });
    } catch (error) {
      if (gone.aborted) return;
      if (!isTransientUpstreamFailure(error)) throw error;
      sendRetryLater(res, upstreamFetchRetryReason(error));
      return;
    }
    const type = upstream.contentType ?? "";
    if (normalizedPath.includes(".m3u8") || /mpegurl/i.test(type)) {
      let text: string;
      try {
        text = await upstream.text();
      } catch (error) {
        if (gone.aborted) return;
        if (!isTransientUpstreamFailure(error)) throw error;
        sendRetryLater(res, upstreamFetchRetryReason(error));
        return;
      }
      if (upstream.status !== 200 || !text.includes("#EXTM3U")) {
        sendRetryLater(res, manifestRetryReason(upstream.status, text));
        return;
      }
      const rewritten = rewritePlaylist(text, session.sessionId, normalizedPath, aceOrigin);
      session.allowPlaylists(rewritten.playlists);
      session.allowSegments(rewritten.segments);
      res.writeHead(200, {
        "content-type": "application/vnd.apple.mpegurl",
        "cache-control": "no-store",
      });
      res.end(rewritten.body);
      return;
    }
    const responseHeaders: Record<string, string> = {
      "content-type": type || "application/octet-stream",
      "cache-control": "no-store",
    };
    if (upstream.contentLength) responseHeaders["content-length"] = upstream.contentLength;
    if (upstream.contentRange) responseHeaders["content-range"] = upstream.contentRange;
    if (upstream.acceptRanges) responseHeaders["accept-ranges"] = upstream.acceptRanges;
    res.writeHead(upstream.status, responseHeaders);
    if (!upstream.stream) {
      res.end();
      return;
    }
    try {
      await pipeline(Readable.fromWeb(upstream.stream as never), res);
    } catch (error) {
      if (gone.aborted || session.controller.signal.aborted) return;
      throw error;
    }
  }

  return Object.assign(server, {
    async shutdown() {
      const closed = server.listening
        ? new Promise<void>((resolve, reject) => {
            server.close((error) => (error ? reject(error) : resolve()));
            server.closeIdleConnections?.();
          })
        : Promise.resolve();
      await Promise.all([disposeResources(), closed]);
    },
  });
}

function sendRetryLater(res: ServerResponse, reason: UpstreamReason) {
  res.writeHead(503, {
    "content-type": "text/plain; charset=utf-8",
    "cache-control": "no-store",
    "retry-after": "1",
    "x-bootlyga-upstream-reason": reason,
  });
  res.end("buscando pares");
}

function isTransientUpstreamFailure(error: unknown): boolean {
  if (error instanceof HttpError) return error.status === 504;
  return true;
}

function upstreamFetchRetryReason(error: unknown): UpstreamReason {
  if (error instanceof HttpError && error.status === 504) return "engine_timeout";
  return "upstream_error";
}

function manifestRetryReason(status: number, text: string): UpstreamReason {
  if (status !== 200) return "engine_http_error";
  const trimmed = text.trim();
  if (trimmed.length === 0) return "manifest_not_ready";
  if (text.includes("#EXT")) return "manifest_invalid";
  return "manifest_not_ready";
}

function security(res: ServerResponse) {
  res.setHeader("x-content-type-options", "nosniff");
  res.setHeader("referrer-policy", "no-referrer");
  res.setHeader("x-frame-options", "DENY");
  res.setHeader(
    "content-security-policy",
    [
      "default-src 'self'",
      "script-src 'self' blob:",
      "style-src 'self'",
      "font-src 'self' data:",
      "img-src 'self' data:",
      "connect-src 'self'",
      "media-src 'self' blob:",
      "worker-src 'self' blob:",
      "object-src 'none'",
      "base-uri 'self'",
      "frame-ancestors 'none'",
    ].join("; "),
  );
}

function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  extraHeaders?: Record<string, string>,
) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(data),
    "cache-control": "no-store",
    ...extraHeaders,
  });
  res.end(data);
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let settled = false;
    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      chunks.length = 0;
      reject(error);
    };
    req.on("data", (chunk: Buffer) => {
      if (settled) return;
      size += chunk.length;
      if (size > 1_000_000) {
        fail(new HttpError(413, "El cuerpo es demasiado grande."));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks).toString("utf8"));
    });
    req.on("error", fail);
  });
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const text = await readBody(req);
  if (!text.trim()) return {};
  try {
    const value = JSON.parse(text) as unknown;
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("no");
    return value as Record<string, unknown>;
  } catch {
    throw new HttpError(400, "JSON no válido.");
  }
}

function stringField(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function firstString(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value;
  }
  return "";
}

function optionalString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function headerOne(value: string | string[] | undefined): string | null {
  if (Array.isArray(value)) return value[0] ?? null;
  return value ?? null;
}

function clientGone(req: IncomingMessage, res: ServerResponse): AbortSignal {
  const controller = new AbortController();
  const abort = () => {
    if (!res.writableEnded) controller.abort();
  };
  req.on("aborted", abort);
  req.on("close", () => {
    if (!req.complete && !res.writableEnded) controller.abort();
  });
  res.on("close", abort);
  return controller.signal;
}

function isHlsReadRequest(method: string | undefined, pathname: string): boolean {
  if (method !== "GET") return false;
  return /^\/v1\/hls\/[^/]+\/(index\.m3u8|media)$/.test(pathname);
}

function useSecureCookie(req: IncomingMessage, mode: Config["secureCookie"]): boolean {
  if (mode === "true") return true;
  if (mode === "false") return false;
  if ((req.socket as { encrypted?: boolean }).encrypted) return true;
  const forwarded = headerOne(req.headers["x-forwarded-proto"]);
  if (!forwarded) return false;
  const first = forwarded.split(",")[0]?.trim().toLowerCase();
  return first === "https";
}
