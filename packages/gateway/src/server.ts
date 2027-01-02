import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import {
  addChannel,
  addEvent,
  addSource,
  CatalogError,
  importM3u,
  normalizeAceId,
  removeChannel,
  removeEvent,
  removeSource,
  reorderSources,
  replaceEventsBySource,
  updateChannel,
  updateSource,
  type CapabilitiesResponse,
  type Catalog,
} from "@bootleague/domain";
import {
  clearHlsSetCookie,
  clearSessionSetCookie,
  createHlsCookieSigner,
  createSessionCookieSigner,
  formatHlsSetCookie,
  formatSessionSetCookie,
  queryCarriesToken,
  resolveSecureCookie,
  tokenHashMatchesPrefix,
  validateCsrfRequest,
} from "./auth.ts";
import {
  createAuthStore,
  normalizeAccountName,
  sanitizeDeviceName,
  type AuthContext,
  type AuthStore,
} from "./authStore.ts";
import {
  createCatalogChecker,
  DEFAULT_REAL_CATALOG_CHECK_RATE_LIMIT,
  DEFAULT_REAL_CATALOG_CHECK_RATE_WINDOW_MS,
  type CatalogChecker,
  type CatalogCheckerOptions,
} from "./catalogCheck.ts";
import { createCatalogStore, type CatalogStore } from "./catalogStore.ts";
import {
  DEFAULT_HTTP_HEADERS_TIMEOUT_MS,
  DEFAULT_HTTP_REQUEST_TIMEOUT_MS,
  type Config,
} from "./config.ts";
import {
  applyCors,
  isApplicationJsonContentType,
} from "./cors.ts";
import { normalizeDeviceUserCode } from "./deviceFlow.ts";
import { createEngine, type Engine, type EngineResponse } from "./engine.ts";
import { HttpError, type UpstreamReason } from "./errors.ts";
import { createHealthTracker, type HealthTracker, type HealthTrackerOptions } from "./healthTracker.ts";
import {
  createHealthReportThrottle,
  DEFAULT_HEALTH_REPORT_THROTTLE_MS,
  type HealthReportThrottle,
} from "./healthReportThrottle.ts";
import { rewritePlaylist } from "./hls.ts";
import { log } from "./log.ts";
import { createLogoProxy, type LogoProxy, type LogoProxyOptions } from "./logoProxy.ts";
import { createM3uSourcesManager, type M3uSourceFetcher, type M3uSourcesManager } from "./m3uSourcesManager.ts";
import { createM3uSourcesStore, type M3uSourcesStore } from "./m3uSourcesStore.ts";
import { isSafeMediaPath, isUuid } from "./paths.ts";
import {
  filterEvents,
  parseAddSource,
  parseCatalogCheckRequest,
  parseDevicePatch,
  parseEventInput,
  parseImportEvents,
  parseOptionalGroups,
  parseReorderSources,
  parseReportHealth,
  parseUpdateChannel,
  parseUpdateSource,
  parseUpsertM3uSource,
  validateM3uImport,
} from "./payloads.ts";
import {
  classifyPublicRoute,
  createBoundedRateLimiter,
  DEFAULT_RATE_LIMIT_MAX_KEYS,
  hasUnsafeRawPath,
  isMutatingMethod,
} from "./publicIngress.ts";
import { createSessions, type SessionManager } from "./sessions.ts";
import { isAuthenticatedAssetPath, serveStatic } from "./static.ts";
import { normalizeRateLimitIpKey, resolveClientIp } from "./trustedProxy.ts";

const TOKEN_IN_QUERY = "La clave no se acepta en la query. Usa la cabecera Authorization: Bearer.";
const DEFAULT_SHUTDOWN_TIMEOUT_MS = 5_000;

export type IngressKind = "admin" | "public";

export type AppDeps = {
  engine?: Engine;
  sessions?: SessionManager;
  catalog?: CatalogStore;
  health?: HealthTracker;
  healthOptions?: Omit<HealthTrackerOptions, "catalog" | "clock">;
  authStore?: AuthStore;
  healthReportThrottle?: HealthReportThrottle;
  healthReportThrottleMs?: number;
  logoProxy?: LogoProxy;
  logoProxyOptions?: Omit<LogoProxyOptions, "clock">;
  m3uSourcesStore?: M3uSourcesStore;
  m3uSourcesManager?: M3uSourcesManager;
  m3uSourceFetcher?: M3uSourceFetcher;
  catalogChecker?: CatalogChecker;
  catalogCheckerOptions?: Omit<CatalogCheckerOptions, "readCatalog" | "clock" | "engineProbe">;
  realCatalogCheckRateLimit?: number;
  realCatalogCheckRateWindowMs?: number;
  enablePublicListener?: boolean;
  publicRateLimitMaxKeys?: number;
  shutdownTimeoutMs?: number;
  httpHeadersTimeoutMs?: number;
  httpRequestTimeoutMs?: number;
  bodyReadTimeoutMs?: number;
};

export type AppServer = Server & {
  publicServer: Server | null;
  activeHlsStreamCount(): number;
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
  const authStore = deps.authStore ?? createAuthStore({
    dbPath: config.authDbPath,
    clock: config.clock,
  });
  const sessions = deps.sessions ?? createSessions({
    engine,
    clock: config.clock,
    maxSessions: config.maxSessions,
    maxViewers: config.maxViewers,
    maxSessionsPerDevice: config.maxSessionsPerDevice,
    maxSessionsPerAccount: config.maxSessionsPerAccount,
    ttlMs: config.ttlMs,
    viewerGraceMs: config.viewerGraceMs,
    startupTimeoutMs: config.startupTimeoutMs,
    onOpenResult: (aceId, ok) => {
      if (!ok) health.recordOpenOutcome(aceId, false);
    },
  });
  const healthReportThrottle = deps.healthReportThrottle ?? createHealthReportThrottle({
    clock: config.clock,
    windowMs: deps.healthReportThrottleMs ?? DEFAULT_HEALTH_REPORT_THROTTLE_MS,
  });
  const logoProxy = deps.logoProxy ?? createLogoProxy({
    clock: config.clock,
    ...deps.logoProxyOptions,
  });
  const m3uSourcesStore = deps.m3uSourcesStore ?? createM3uSourcesStore(config.m3uSourcesPath);
  const m3uSources = deps.m3uSourcesManager ?? createM3uSourcesManager({
    store: m3uSourcesStore,
    clock: config.clock,
    mutateCatalog,
    fetchText: deps.m3uSourceFetcher,
  });
  void m3uSources.start().catch((error: unknown) => {
    log("warn", "no se pudieron programar las fuentes m3u guardadas", {
      message: error instanceof Error ? error.message : "error",
    });
  });
  const hlsCookies = createHlsCookieSigner(authStore.getHmacSecret());
  const sessionCookies = createSessionCookieSigner(authStore.getSessionHmacSecret());
  const sessionOpenHits = new Map<string, number[]>();
  const realCatalogCheckHits = new Map<string, number[]>();
  const realCatalogCheckRateLimit = deps.realCatalogCheckRateLimit ?? DEFAULT_REAL_CATALOG_CHECK_RATE_LIMIT;
  const realCatalogCheckRateWindowMs = deps.realCatalogCheckRateWindowMs ?? DEFAULT_REAL_CATALOG_CHECK_RATE_WINDOW_MS;
  const publicRateLimitMaxKeys = deps.publicRateLimitMaxKeys ?? DEFAULT_RATE_LIMIT_MAX_KEYS;
  const publicUnauthLimiter = createBoundedRateLimiter({
    limit: config.publicUnauthRateLimit,
    windowMs: config.publicRateWindowMs,
    maxKeys: publicRateLimitMaxKeys,
    clock: config.clock,
  });
  const publicApiLimiter = createBoundedRateLimiter({
    limit: config.publicApiRateLimit,
    windowMs: config.publicRateWindowMs,
    maxKeys: publicRateLimitMaxKeys,
    clock: config.clock,
  });
  const publicHlsLimiter = createBoundedRateLimiter({
    limit: config.publicHlsRateLimit,
    windowMs: config.publicRateWindowMs,
    maxKeys: publicRateLimitMaxKeys,
    clock: config.clock,
  });
  const inviteIpLimiter = createBoundedRateLimiter({
    limit: config.inviteIpRateLimit,
    windowMs: config.inviteRateWindowMs,
    maxKeys: publicRateLimitMaxKeys,
    clock: config.clock,
  });
  const inviteTokenLimiter = createBoundedRateLimiter({
    limit: config.inviteTokenRateLimit,
    windowMs: config.inviteRateWindowMs,
    maxKeys: publicRateLimitMaxKeys,
    clock: config.clock,
  });
  const deviceFlowStartIpLimiter = createBoundedRateLimiter({
    limit: config.deviceFlowStartIpRateLimit,
    windowMs: config.deviceFlowRateWindowMs,
    maxKeys: publicRateLimitMaxKeys,
    clock: config.clock,
  });
  const deviceFlowApproveIpLimiter = createBoundedRateLimiter({
    limit: config.deviceFlowApproveIpRateLimit,
    windowMs: config.deviceFlowRateWindowMs,
    maxKeys: publicRateLimitMaxKeys,
    clock: config.clock,
  });
  const deviceFlowApproveCodeLimiter = createBoundedRateLimiter({
    limit: config.deviceFlowApproveCodeRateLimit,
    windowMs: config.deviceFlowRateWindowMs,
    maxKeys: publicRateLimitMaxKeys,
    clock: config.clock,
  });
  const deviceFlowPollIpLimiter = createBoundedRateLimiter({
    limit: config.deviceFlowPollIpRateLimit,
    windowMs: config.deviceFlowPollRateWindowMs,
    maxKeys: publicRateLimitMaxKeys,
    clock: config.clock,
  });
  const deviceFlowPollSecretLimiter = createBoundedRateLimiter({
    limit: config.deviceFlowPollSecretRateLimit,
    windowMs: config.deviceFlowPollRateWindowMs,
    maxKeys: publicRateLimitMaxKeys,
    clock: config.clock,
  });
  const shutdownTimeoutMs = deps.shutdownTimeoutMs ?? DEFAULT_SHUTDOWN_TIMEOUT_MS;
  const httpHeadersTimeoutMs = deps.httpHeadersTimeoutMs ?? DEFAULT_HTTP_HEADERS_TIMEOUT_MS;
  const httpRequestTimeoutMs = deps.httpRequestTimeoutMs ?? DEFAULT_HTTP_REQUEST_TIMEOUT_MS;
  const bodyReadTimeoutMs = deps.bodyReadTimeoutMs ?? httpRequestTimeoutMs;
  const readJson = (req: IncomingMessage) => readJsonWithTimeout(req, bodyReadTimeoutMs);
  const activeHlsStreams = new Set<{
    controller: AbortController;
    res: ServerResponse;
    done: Promise<void>;
    deviceId: string;
    accountId: string | null;
  }>();
  let probeAt = Number.NEGATIVE_INFINITY;
  let probeValue = { ok: false, version: null as string | null };
  const catalogChecker = deps.catalogChecker ?? createCatalogChecker({
    readCatalog: () => health.readCatalog(),
    mutateCatalog,
    clock: config.clock,
    engineProbe: () => engineStatus(),
    engine,
    hasActivePlaybackSessions: () => sessions.stats().activeSessions > 0,
    ...deps.catalogCheckerOptions,
  });

  function createListener(ingress: IngressKind): Server {
    const connectionsCheckingInterval = Math.max(
      50,
      Math.min(2_000, Math.floor(Math.min(httpHeadersTimeoutMs, httpRequestTimeoutMs) / 4)),
    );
    const srv = createServer({ connectionsCheckingInterval }, (req, res) => {
      void handle(req, res, ingress).catch((error: unknown) => {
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
          const extraHeaders: Record<string, string> = {};
          if (error.status === 413 || error.status === 408) {
            extraHeaders.connection = "close";
          }
          if (error.retryAfterSec !== undefined) {
            extraHeaders["retry-after"] = String(error.retryAfterSec);
          }
          sendJson(
            res,
            error.status,
            payload,
            Object.keys(extraHeaders).length > 0 ? extraHeaders : undefined,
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
    // Node.js requestTimeout limita solo la recepción de la petición, no la escritura de respuestas HLS largas.
    srv.headersTimeout = httpHeadersTimeoutMs;
    srv.requestTimeout = httpRequestTimeoutMs;
    return srv;
  }

  const server = createListener("admin");
  const publicServer = (config.publicPort !== null || deps.enablePublicListener === true)
    ? createListener("public")
    : null;

  let shutdownPromise: Promise<void> | null = null;

  function registerActiveHlsStream(
    res: ServerResponse,
    ctx: AuthContext,
  ): {
    controller: AbortController;
    finish: () => void;
  } {
    let deviceCount = 0;
    for (const stream of activeHlsStreams) {
      if (stream.deviceId === ctx.deviceId) deviceCount += 1;
    }
    if (deviceCount >= config.maxHlsStreamsPerDevice) {
      throw new HttpError(
        429,
        "Demasiados streams HLS para este dispositivo.",
        "hls_stream_limit",
        2,
      );
    }
    if (activeHlsStreams.size >= config.maxHlsStreamsGlobal) {
      throw new HttpError(
        503,
        "El servidor está atendiendo demasiados streams HLS.",
        "hls_server_busy",
        3,
      );
    }
    const controller = new AbortController();
    let resolveDone!: () => void;
    const done = new Promise<void>((resolve) => {
      resolveDone = resolve;
    });
    const entry = {
      controller,
      res,
      done,
      deviceId: ctx.deviceId,
      accountId: ctx.accountId ?? null,
    };
    activeHlsStreams.add(entry);
    let finished = false;
    return {
      controller,
      finish: () => {
        if (finished) return;
        finished = true;
        activeHlsStreams.delete(entry);
        resolveDone();
      },
    };
  }

  function abortStreamsForDevice(deviceId: string): void {
    for (const stream of activeHlsStreams) {
      if (stream.deviceId !== deviceId) continue;
      stream.controller.abort();
      if (!stream.res.writableEnded) {
        stream.res.destroy();
      }
    }
  }

  function abortStreamsForAccount(accountId: string): void {
    for (const stream of activeHlsStreams) {
      if (stream.accountId !== accountId) continue;
      stream.controller.abort();
      if (!stream.res.writableEnded) {
        stream.res.destroy();
      }
    }
  }

  function appendSetCookie(res: ServerResponse, cookie: string): void {
    const existing = res.getHeader("set-cookie");
    if (!existing) {
      res.setHeader("set-cookie", cookie);
      return;
    }
    const list = Array.isArray(existing) ? existing.map(String) : [String(existing)];
    res.setHeader("set-cookie", [...list, cookie]);
  }

  async function mutateCatalog<T>(
    fn: (current: Catalog) => { catalog: Catalog; value: T },
  ): Promise<T> {
    await health.flush();
    return catalog.change(fn);
  }

  function secureCookieFor(req: IncomingMessage, ingress: IngressKind): boolean {
    if (ingress === "public") return true;
    return resolveSecureCookie(config.secureCookie, {
      encrypted: (req.socket as { encrypted?: boolean }).encrypted,
      remoteAddress: req.socket.remoteAddress ?? null,
      forwardedProto: headerOne(req.headers["x-forwarded-proto"]),
      trustedProxies: config.trustedProxyIps,
    });
  }

  function issueHlsCookie(req: IncomingMessage, deviceId: string, ingress: IngressKind): string {
    return formatHlsSetCookie(
      hlsCookies.issue(config.clock.now(), config.hlsCookieTtlSec, deviceId),
      { maxAge: config.hlsCookieTtlSec, secure: secureCookieFor(req, ingress) },
    );
  }

  function issueSessionCookie(req: IncomingMessage, deviceId: string, tokenHash: string, ingress: IngressKind): string {
    return formatSessionSetCookie(
      sessionCookies.issue(config.clock.now(), config.sessionCookieTtlSec, deviceId, tokenHash),
      { maxAge: config.sessionCookieTtlSec, secure: secureCookieFor(req, ingress) },
    );
  }

  function authorizeAuthenticatedAsset(
    req: IncomingMessage,
    res: ServerResponse,
    ingress: IngressKind,
  ): boolean {
    const authHeader = headerOne(req.headers.authorization) ?? undefined;
    const cookieHeader = headerOne(req.headers.cookie) ?? undefined;
    const hasAuthHeader = Boolean(authHeader?.trim());

    if (hasAuthHeader) {
      const authResult = authStore.resolveBearer(authHeader, config.token);
      if (!authResult.ok) {
        sendJson(res, 401, { error: "No autorizado." });
        return false;
      }
      if (
        ingress === "public" &&
        (authResult.ctx.isMaster || authResult.ctx.role !== "lector" || !authResult.ctx.accountId)
      ) {
        sendJson(res, 401, { error: "No autorizado." });
        return false;
      }
      authStore.touchLastSeen(authResult.ctx.deviceId, config.clock.now());
      return true;
    }

    const cookieResolved = resolveSessionCookie(req, res, cookieHeader, ingress);
    if (cookieResolved) return true;

    if (sessionCookies.hasCookie(cookieHeader)) {
      appendSetCookie(res, clearSessionSetCookie(secureCookieFor(req, ingress)));
    }
    sendJson(res, 401, { error: "No autorizado." });
    return false;
  }

  async function serveAuthenticatedAsset(
    req: IncomingMessage,
    res: ServerResponse,
    pathname: string,
    ingress: IngressKind,
  ): Promise<void> {
    if (!authorizeAuthenticatedAsset(req, res, ingress)) return;
    const served = await serveStatic(config.webRoot!, pathname, res, {
      cacheControl: "private, no-store",
    });
    if (!served) sendJson(res, 404, { error: "No existe." });
  }

  function resolveSessionCookie(
    req: IncomingMessage,
    res: ServerResponse,
    cookieHeader: string | undefined,
    ingress: IngressKind,
    opts: { deferSideEffects?: boolean } = {},
  ): { ctx: AuthContext; applySideEffects: () => void } | null {
    const now = config.clock.now();
    const verified = sessionCookies.verify(cookieHeader, now);
    if (!verified.ok) return null;
    const info = authStore.activeDeviceInfo(verified.deviceId);
    if (!info) return null;
    if (!tokenHashMatchesPrefix(info.tokenHash, verified.tokenHashPrefix)) return null;
    if (ingress === "public" && (info.role !== "lector" || !info.accountId)) return null;
    const applySideEffects = () => {
      authStore.touchLastSeen(info.deviceId, now);
      if (sessionCookies.shouldRenew(cookieHeader, now, config.sessionCookieTtlSec)) {
        appendSetCookie(res, issueSessionCookie(req, info.deviceId, info.tokenHash, ingress));
      }
    };
    if (!opts.deferSideEffects) {
      applySideEffects();
    }
    return {
      ctx: {
        deviceId: info.deviceId,
        role: info.role,
        isMaster: false,
        accountId: info.accountId,
        accountName: info.accountName,
      },
      applySideEffects,
    };
  }

  function requireCsrf(req: IncomingMessage, res: ServerResponse, ingress: IngressKind): boolean {
    const check = validateCsrfRequest(req, {
      trustedProxies: config.trustedProxyIps,
      allowLoopbackProxy: ingress === "admin",
      allowedOrigins: ingress === "admin" ? config.corsOrigins : undefined,
    });
    if (check.ok) return true;
    sendJson(res, 403, {
      error: "Petición rechazada por protección CSRF.",
      code: "csrf_rejected",
    });
    return false;
  }

  async function handleInviteRedeem(
    req: IncomingMessage,
    res: ServerResponse,
    ingress: IngressKind,
  ): Promise<void> {
    if (!isApplicationJsonContentType(req.headers["content-type"])) {
      sendJson(res, 415, { error: "Se requiere Content-Type application/json." });
      return;
    }
    if (!requireCsrf(req, res, ingress)) return;

    // Límite fail-closed por IP (/64 en IPv6) antes de consultar SQLite: bloquea incluso si la invitación es válida.
    const clientIp = resolveClientIp(req, config.trustedProxyIps);
    const ipKey = normalizeRateLimitIpKey(clientIp);
    const ipHit = inviteIpLimiter.consume(ipKey);
    if (!ipHit.ok) {
      sendJson(
        res,
        429,
        { error: "Demasiados intentos de activación. Espera un momento.", code: "too_many_attempts" },
        { "retry-after": String(ipHit.retryAfterSec) },
      );
      return;
    }

    const body = await readJson(req);
    const rawToken = stringField(body.token).trim();
    if (!rawToken || rawToken.length > 256) {
      sendJson(res, 400, { error: "Falta el enlace o código de invitación.", code: "invalid_invite" });
      return;
    }

    // Límite fail-closed por invitación (clave = SHA-256 del token) antes de consultar SQLite.
    const tokenKey = createHash("sha256").update(rawToken, "utf8").digest("hex");
    const tokenHit = inviteTokenLimiter.consume(tokenKey);
    if (!tokenHit.ok) {
      sendJson(
        res,
        429,
        { error: "Demasiados intentos sobre esta invitación. Espera un momento.", code: "too_many_attempts" },
        { "retry-after": String(tokenHit.retryAfterSec) },
      );
      return;
    }

    const deviceName = sanitizeDeviceName(body.name);
    const redeemed = authStore.redeemInvite(
      rawToken,
      deviceName,
      config.clock.now(),
      config.maxDevicesPerAccount,
    );
    if (!redeemed.ok) {
      sendJson(res, redeemed.status, { error: redeemed.error, code: redeemed.code });
      return;
    }

    appendSetCookie(res, issueSessionCookie(req, redeemed.deviceId, redeemed.tokenHash, ingress));
    sendJson(res, 201, {
      accountId: redeemed.accountId,
      accountName: redeemed.accountName,
      deviceId: redeemed.deviceId,
      role: "lector",
    });
  }

  async function handleLogout(
    req: IncomingMessage,
    res: ServerResponse,
    ingress: IngressKind,
    hasBearer: boolean,
  ): Promise<void> {
    const authHeader = headerOne(req.headers.authorization) ?? undefined;
    const cookieHeader = headerOne(req.headers.cookie) ?? undefined;
    let targetDeviceId: string | null = null;

    if (hasBearer) {
      const authResult = authStore.resolveBearer(authHeader, config.token);
      if (authResult.ok && !authResult.ctx.isMaster) {
        if (ingress === "admin" || (authResult.ctx.role === "lector" && Boolean(authResult.ctx.accountId))) {
          targetDeviceId = authResult.ctx.deviceId;
        }
      }
    } else {
      if (!requireCsrf(req, res, ingress)) return;
      if (cookieHeader) {
        const cookieResolved = resolveSessionCookie(req, res, cookieHeader, ingress, {
          deferSideEffects: true,
        });
        if (cookieResolved && !cookieResolved.ctx.isMaster) {
          targetDeviceId = cookieResolved.ctx.deviceId;
        }
      }
    }

    if (targetDeviceId) {
      const revoked = authStore.revokeDevice(
        targetDeviceId,
        new Date(config.clock.now()).toISOString(),
        { allowLastAdmin: true },
      );
      if (revoked.ok) {
        abortStreamsForDevice(targetDeviceId);
        await sessions.releaseDevice(targetDeviceId);
        publicApiLimiter.deleteKey(targetDeviceId);
        publicHlsLimiter.deleteKey(targetDeviceId);
      }
    }

    const secure = secureCookieFor(req, ingress);
    appendSetCookie(res, clearSessionSetCookie(secure));
    appendSetCookie(res, clearHlsSetCookie(secure));
    sendJson(res, 200, { ok: true });
  }

  async function handleDeviceFlowStart(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    if (!isApplicationJsonContentType(req.headers["content-type"])) {
      sendJson(res, 415, { error: "Se requiere Content-Type application/json." });
      return;
    }
    const clientIp = resolveClientIp(req, config.trustedProxyIps);
    const ipKey = normalizeRateLimitIpKey(clientIp);
    const ipHit = deviceFlowStartIpLimiter.consume(ipKey);
    if (!ipHit.ok) {
      sendJson(
        res,
        429,
        { error: "Demasiadas solicitudes de vinculación. Espera unos minutos.", code: "too_many_attempts" },
        { "retry-after": String(ipHit.retryAfterSec) },
      );
      return;
    }

    const body = await readJson(req);
    const deviceName = sanitizeDeviceName(body.deviceName ?? "Android TV");
    const started = authStore.startDeviceFlow(deviceName, config.clock.now());
    if (!started.ok) {
      sendJson(res, started.status, { error: started.error, code: started.code });
      return;
    }
    sendJson(res, 201, {
      userCode: started.userCode,
      pollSecret: started.pollSecret,
      expiresAt: started.expiresAt,
      expiresInSec: started.expiresInSec,
      intervalSec: started.intervalSec,
    });
  }

  async function handleDeviceFlowPoll(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    if (!isApplicationJsonContentType(req.headers["content-type"])) {
      sendJson(res, 415, { error: "Se requiere Content-Type application/json." });
      return;
    }
    const clientIp = resolveClientIp(req, config.trustedProxyIps);
    const ipKey = normalizeRateLimitIpKey(clientIp);
    const ipHit = deviceFlowPollIpLimiter.consume(ipKey);
    if (!ipHit.ok) {
      sendJson(
        res,
        429,
        { error: "Demasiadas comprobaciones. Espera un momento.", code: "too_many_attempts" },
        { "retry-after": String(ipHit.retryAfterSec) },
      );
      return;
    }

    const body = await readJson(req);
    const pollSecret = stringField(body.pollSecret).trim();
    if (!pollSecret || pollSecret.length > 256) {
      sendJson(res, 400, { error: "Falta pollSecret.", code: "invalid_poll_secret" });
      return;
    }

    const secretKey = createHash("sha256").update(pollSecret, "utf8").digest("hex");
    const secretHit = deviceFlowPollSecretLimiter.consume(secretKey);
    if (!secretHit.ok) {
      sendJson(
        res,
        429,
        { error: "Demasiadas comprobaciones sobre esta solicitud. Espera un momento.", code: "too_many_attempts" },
        { "retry-after": String(secretHit.retryAfterSec) },
      );
      return;
    }

    const polled = authStore.pollDeviceFlow(pollSecret, config.clock.now());
    if (!polled.ok) {
      const extraHeaders = polled.status === 429
        ? { "retry-after": String(polled.retryAfterSec) }
        : undefined;
      sendJson(res, polled.status, { error: polled.error, code: polled.code }, extraHeaders);
      return;
    }
    if (polled.state === "pending") {
      sendJson(res, 200, {
        status: "pending",
        expiresAt: polled.expiresAt,
        intervalSec: polled.intervalSec,
      });
      return;
    }
    sendJson(res, 200, {
      status: "approved",
      token: polled.token,
      deviceId: polled.deviceId,
      deviceName: polled.deviceName,
      role: polled.role,
      accountId: polled.accountId,
    });
  }

  async function handleDeviceFlowApprove(
    req: IncomingMessage,
    res: ServerResponse,
    ctx: AuthContext,
  ): Promise<void> {
    if (!isApplicationJsonContentType(req.headers["content-type"])) {
      sendJson(res, 415, { error: "Se requiere Content-Type application/json." });
      return;
    }

    // Límite fail-closed por IP (/64 en IPv6) antes de consultar SQLite: bloquea aunque el código sea correcto.
    const clientIp = resolveClientIp(req, config.trustedProxyIps);
    const ipKey = normalizeRateLimitIpKey(clientIp);
    const ipHit = deviceFlowApproveIpLimiter.consume(ipKey);
    if (!ipHit.ok) {
      sendJson(
        res,
        429,
        { error: "Demasiados intentos de vinculación. Espera unos minutos.", code: "too_many_attempts" },
        { "retry-after": String(ipHit.retryAfterSec) },
      );
      return;
    }

    const body = await readJson(req);
    const normalizedCode = normalizeDeviceUserCode(body.code);
    if (!normalizedCode) {
      sendJson(res, 400, {
        error: "El código debe tener 8 caracteres válidos (sin 0, O, 1 ni I).",
        code: "invalid_code",
      });
      return;
    }

    const requestedAccountId = optionalString(body.accountId);
    let targetAccountId: string;
    if (ctx.accountId) {
      if (requestedAccountId && requestedAccountId !== ctx.accountId) {
        sendJson(res, 403, {
          error: "Solo puedes vincular televisiones a tu propia cuenta.",
          code: "account_mismatch",
        });
        return;
      }
      targetAccountId = ctx.accountId;
    } else if (ctx.role === "admin") {
      if (!requestedAccountId) {
        sendJson(res, 400, {
          error: "Debes seleccionar una cuenta familiar activa para vincular la TV.",
          code: "account_required",
        });
        return;
      }
      targetAccountId = requestedAccountId;
    } else {
      sendJson(res, 403, {
        error: "Tu dispositivo no está vinculado a ninguna cuenta familiar.",
        code: "account_required",
      });
      return;
    }

    // Límite fail-closed por código antes de consultar SQLite: bloquea aunque se acierte tras agotarse.
    const codeKey = createHash("sha256").update(normalizedCode, "utf8").digest("hex");
    const codeHit = deviceFlowApproveCodeLimiter.consume(codeKey);
    if (!codeHit.ok) {
      sendJson(
        res,
        429,
        { error: "Demasiados intentos sobre este código. Genera uno nuevo en la TV.", code: "too_many_attempts" },
        { "retry-after": String(codeHit.retryAfterSec) },
      );
      return;
    }

    const requestedDeviceName = optionalString(body.deviceName);
    const approved = authStore.approveDeviceFlow({
      normalizedCode,
      approverDeviceId: ctx.deviceId,
      accountId: targetAccountId,
      requestedDeviceName,
      nowMs: config.clock.now(),
      maxDevicesPerAccount: config.maxDevicesPerAccount,
    });
    if (!approved.ok) {
      sendJson(res, approved.status, { error: approved.error, code: approved.code });
      return;
    }
    sendJson(res, 200, {
      ok: true,
      deviceId: approved.deviceId,
      deviceName: approved.deviceName,
      role: approved.role,
      accountId: approved.accountId,
    });
  }

  function maybeRenewHlsCookie(
    req: IncomingMessage,
    res: ServerResponse,
    deviceId: string,
    ingress: IngressKind,
  ): void {
    const cookieHeader = headerOne(req.headers.cookie) ?? undefined;
    if (!hlsCookies.shouldRenew(cookieHeader, config.clock.now(), config.hlsCookieTtlSec)) return;
    appendSetCookie(res, issueHlsCookie(req, deviceId, ingress));
  }

  function rejectHlsAuth(req: IncomingMessage, res: ServerResponse, ingress: IngressKind): void {
    const secure = secureCookieFor(req, ingress);
    appendSetCookie(res, clearHlsSetCookie(secure));
    if (sessionCookies.hasCookie(headerOne(req.headers.cookie) ?? undefined)) {
      appendSetCookie(res, clearSessionSetCookie(secure));
    }
    sendJson(res, 401, { error: "No autorizado." });
  }

  function requireAdmin(ctx: AuthContext, res: ServerResponse): boolean {
    if (ctx.role === "admin") return true;
    sendJson(res, 403, { error: "Permiso denegado." });
    return false;
  }

  function consumeSessionOpen(deviceId: string): { ok: true } | { ok: false; retryAfterSec: number } {
    const now = config.clock.now();
    const windowMs = config.sessionOpenRateWindowMs;
    const limit = config.sessionOpenRateLimit;
    for (const [id, timestamps] of sessionOpenHits) {
      const fresh = timestamps.filter((at) => now - at < windowMs);
      if (fresh.length === 0) {
        sessionOpenHits.delete(id);
      } else if (fresh.length !== timestamps.length) {
        sessionOpenHits.set(id, fresh);
      }
    }
    const hits = sessionOpenHits.get(deviceId) ?? [];
    if (hits.length >= limit) {
      const oldest = hits[0] ?? now;
      sessionOpenHits.set(deviceId, hits);
      return { ok: false, retryAfterSec: Math.max(1, Math.ceil((oldest + windowMs - now) / 1000)) };
    }
    hits.push(now);
    sessionOpenHits.set(deviceId, hits);
    return { ok: true };
  }

  function consumeRealCatalogCheck(deviceId: string): { ok: true } | { ok: false; retryAfterSec: number } {
    const now = config.clock.now();
    const windowMs = realCatalogCheckRateWindowMs;
    const limit = realCatalogCheckRateLimit;
    for (const [id, timestamps] of realCatalogCheckHits) {
      const fresh = timestamps.filter((at) => now - at < windowMs);
      if (fresh.length === 0) {
        realCatalogCheckHits.delete(id);
      } else if (fresh.length !== timestamps.length) {
        realCatalogCheckHits.set(id, fresh);
      }
    }
    const hits = realCatalogCheckHits.get(deviceId) ?? [];
    if (hits.length >= limit) {
      const oldest = hits[0] ?? now;
      realCatalogCheckHits.set(deviceId, hits);
      return { ok: false, retryAfterSec: Math.max(1, Math.ceil((oldest + windowMs - now) / 1000)) };
    }
    hits.push(now);
    realCatalogCheckHits.set(deviceId, hits);
    return { ok: true };
  }

  function catalogHasAceId(catalog: Catalog, aceId: string): boolean {
    return catalog.sources.some((source) => source.acestreamId === aceId);
  }

  function requireSessionAccess(sessionId: string, ctx: AuthContext) {
    const session = sessions.get(sessionId);
    if (!session) throw new HttpError(404, "No hay esa sesión.");
    if (ctx.role === "admin") return session;
    if (!sessions.hasActiveViewer(sessionId, ctx.deviceId)) {
      throw new HttpError(403, "No puedes acceder a esa sesión.");
    }
    return session;
  }

  async function engineStatus() {
    const now = config.clock.now();
    if (now - probeAt < 2_000) return probeValue;
    probeValue = await engine.probe();
    probeAt = now;
    return probeValue;
  }

  function capabilitiesFor(ingress: IngressKind): CapabilitiesResponse {
    const caps: CapabilitiesResponse = {
      ingress,
      inviteRedeem: true,
      deviceFlow: true,
      manualLogin: ingress === "admin",
      legacyPairing: false,
    };
    if (ingress === "admin" && config.publicOrigin) {
      caps.publicOrigin = config.publicOrigin;
    }
    return caps;
  }

  async function handle(req: IncomingMessage, res: ServerResponse, ingress: IngressKind) {
    security(res);
    let url: URL;
    try {
      url = new URL(req.url ?? "/", "http://gateway.local");
    } catch {
      sendJson(res, 400, { error: "URL no válida." });
      return;
    }

    if (ingress === "public") {
      await handlePublic(req, res, url);
      return;
    }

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
      const cookieHeader = headerOne(req.headers.cookie) ?? undefined;
      const authHeader = headerOne(req.headers.authorization) ?? undefined;
      const hasAuthHeader = Boolean(authHeader?.trim());
      let authorized = false;

      if (hasAuthHeader) {
        const authResult = authStore.resolveBearer(authHeader, config.token);
        if (authResult.ok) {
          authorized = true;
          authStore.touchLastSeen(authResult.ctx.deviceId, config.clock.now());
        }
      } else {
        const cookieResolved = resolveSessionCookie(req, res, cookieHeader, "admin");
        if (cookieResolved) {
          authorized = true;
        }
      }

      if (!authorized) {
        if (!hasAuthHeader && sessionCookies.hasCookie(cookieHeader)) {
          appendSetCookie(res, clearSessionSetCookie(secureCookieFor(req, "admin")));
        }
        sendJson(res, 401, { error: "No autorizado." });
        return;
      }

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

    if (req.method === "GET" && url.pathname === "/v1/capabilities") {
      sendJson(res, 200, capabilitiesFor("admin"));
      return;
    }

    if (req.method === "POST" && url.pathname === "/v1/pairing/redeem") {
      sendJson(res, 410, {
        error: "El emparejamiento por código de 6 dígitos ha sido retirado. Pide un enlace de invitación o vincula tu TV con código de 8 caracteres.",
        code: "legacy_pairing_retired",
      });
      return;
    }

    if (req.method === "POST" && url.pathname === "/v1/invites/redeem") {
      await handleInviteRedeem(req, res, "admin");
      return;
    }

    if (req.method === "POST" && url.pathname === "/v1/auth/logout") {
      const hasBearer = Boolean(headerOne(req.headers.authorization)?.trim());
      await handleLogout(req, res, "admin", hasBearer);
      return;
    }

    if (req.method === "POST" && url.pathname === "/v1/device-flow/start") {
      await handleDeviceFlowStart(req, res);
      return;
    }

    if (req.method === "POST" && url.pathname === "/v1/device-flow/poll") {
      await handleDeviceFlowPoll(req, res);
      return;
    }

    if (url.pathname.startsWith("/v1/")) {
      const cookieHeader = headerOne(req.headers.cookie) ?? undefined;
      const authHeader = headerOne(req.headers.authorization) ?? undefined;
      const hasAuthHeader = Boolean(authHeader?.trim());
      let ctx: AuthContext | null = null;
      let usedCookieAuth = false;
      let applyCookieSideEffects: (() => void) | null = null;

      if (hasAuthHeader) {
        const authResult = authStore.resolveBearer(authHeader, config.token);
        if (authResult.ok) {
          ctx = authResult.ctx;
          authStore.touchLastSeen(ctx.deviceId, config.clock.now());
        } else {
          sendJson(res, authResult.status, { error: authResult.error });
          return;
        }
      } else {
        const cookieResolved = resolveSessionCookie(req, res, cookieHeader, "admin", {
          deferSideEffects: true,
        });
        if (cookieResolved) {
          ctx = cookieResolved.ctx;
          applyCookieSideEffects = cookieResolved.applySideEffects;
          usedCookieAuth = true;
        } else if (isHlsReadRequest(req.method, url.pathname)) {
          const verified = hlsCookies.verify(cookieHeader, config.clock.now());
          const info = verified.ok
            ? (verified.deviceId === "master"
              ? { deviceId: "master", role: "admin" as const, accountId: null, accountName: null }
              : authStore.activeDeviceInfo(verified.deviceId))
            : null;
          if (!verified.ok || !info) {
            rejectHlsAuth(req, res, "admin");
            return;
          }
          ctx = {
            deviceId: info.deviceId,
            role: info.role,
            isMaster: info.deviceId === "master",
            accountId: info.accountId,
            accountName: info.accountName,
          };
          usedCookieAuth = true;
        } else {
          if (sessionCookies.hasCookie(cookieHeader)) {
            appendSetCookie(res, clearSessionSetCookie(secureCookieFor(req, "admin")));
          }
          sendJson(res, 401, { error: "No autorizado." });
          return;
        }
      }

      if (usedCookieAuth && isMutatingMethod(req.method)) {
        if (!requireCsrf(req, res, "admin")) return;
      }
      applyCookieSideEffects?.();

      if (await routeApi(req, res, url, ctx, "admin")) return;
      sendJson(res, 404, { error: "No existe." });
      return;
    }

    if (req.method === "GET" && config.webRoot) {
      const served = await serveStatic(config.webRoot, url.pathname, res);
      if (served) return;
    }
    if (req.method === "GET" && url.pathname === "/robots.txt") {
      const body = "User-agent: *\nDisallow: /\n";
      res.writeHead(200, {
        "content-type": "text/plain; charset=utf-8",
        "content-length": Buffer.byteLength(body),
        "cache-control": "public, max-age=86400",
      });
      res.end(body);
      return;
    }
    sendJson(res, 404, { error: "No existe." });
  }

  async function handlePublic(req: IncomingMessage, res: ServerResponse, url: URL) {
    res.setHeader("x-robots-tag", "noindex, nofollow");
    if (hasUnsafeRawPath(req.url, url.pathname)) {
      sendJson(res, 404, { error: "No existe." });
      return;
    }
    const route = classifyPublicRoute(req.method, url.pathname, Boolean(config.webRoot));
    if (!route.allowed) {
      sendJson(res, 404, { error: "No existe." });
      return;
    }
    if (queryCarriesToken(url)) {
      sendJson(res, 400, { error: TOKEN_IN_QUERY });
      return;
    }
    if (route.kind === "health_live") {
      sendJson(res, 200, { status: "live" });
      return;
    }
    if (route.kind === "robots") {
      const body = "User-agent: *\nDisallow: /\n";
      res.writeHead(200, {
        "content-type": "text/plain; charset=utf-8",
        "content-length": Buffer.byteLength(body),
        "cache-control": "public, max-age=86400",
      });
      res.end(body);
      return;
    }
    if (route.kind === "capabilities") {
      sendJson(res, 200, capabilitiesFor("public"));
      return;
    }
    if (route.kind === "invite_redeem") {
      await handleInviteRedeem(req, res, "public");
      return;
    }
    if (route.kind === "auth_logout") {
      const hasBearer = Boolean(headerOne(req.headers.authorization)?.trim());
      await handleLogout(req, res, "public", hasBearer);
      return;
    }
    if (route.kind === "device_flow_start") {
      await handleDeviceFlowStart(req, res);
      return;
    }
    if (route.kind === "device_flow_poll") {
      await handleDeviceFlowPoll(req, res);
      return;
    }
    if (route.kind === "static") {
      if (isAuthenticatedAssetPath(url.pathname)) {
        await serveAuthenticatedAsset(req, res, url.pathname, "public");
        return;
      }
      const served = await serveStatic(config.webRoot!, url.pathname, res);
      if (!served) sendJson(res, 404, { error: "No existe." });
      return;
    }

    const clientIp = resolveClientIp(req, config.trustedProxyIps);
    const unauthKey = normalizeRateLimitIpKey(clientIp);
    const authHeader = headerOne(req.headers.authorization) ?? undefined;
    const cookieHeader = headerOne(req.headers.cookie) ?? undefined;
    const hasAuthHeader = Boolean(authHeader?.trim());
    const hasSessionCookie = sessionCookies.hasCookie(cookieHeader);
    const hasHlsCookie = route.kind === "hls" && Boolean(cookieHeader?.trim());

    const sendPublicUnauth = () => {
      if (route.kind === "hls") {
        appendSetCookie(res, clearHlsSetCookie(true));
      }
      if (hasSessionCookie) {
        appendSetCookie(res, clearSessionSetCookie(true));
      }
      const unauthHit = publicUnauthLimiter.consume(unauthKey);
      if (!unauthHit.ok) {
        sendJson(
          res,
          429,
          { error: "Demasiados intentos no autorizados. Espera un momento." },
          { "retry-after": String(unauthHit.retryAfterSec) },
        );
        return;
      }
      sendJson(res, 401, { error: "No autorizado." });
    };

    if (!hasAuthHeader && !hasSessionCookie && !hasHlsCookie) {
      sendPublicUnauth();
      return;
    }

    let ctx: AuthContext | null = null;
    let usedCookieAuth = false;
    let applyCookieSideEffects: (() => void) | null = null;
    if (hasAuthHeader) {
      const authResult = authStore.resolveBearer(authHeader, config.token);
      if (
        authResult.ok &&
        !authResult.ctx.isMaster &&
        authResult.ctx.role === "lector" &&
        Boolean(authResult.ctx.accountId)
      ) {
        ctx = authResult.ctx;
        authStore.touchLastSeen(ctx.deviceId, config.clock.now());
      } else if (authResult.ok) {
        // Credencial maestra, de administrador o lector legacy sin cuenta prohibida en la entrada pública.
        sendPublicUnauth();
        return;
      }
    }

    if (!ctx && hasSessionCookie) {
      const cookieResolved = resolveSessionCookie(req, res, cookieHeader, "public", {
        deferSideEffects: true,
      });
      if (cookieResolved) {
        ctx = cookieResolved.ctx;
        applyCookieSideEffects = cookieResolved.applySideEffects;
        usedCookieAuth = true;
      }
    }

    if (!ctx && route.kind === "hls" && hasHlsCookie) {
      const verified = hlsCookies.verify(cookieHeader, config.clock.now());
      if (verified.ok && verified.deviceId !== "master") {
        const info = authStore.activeDeviceInfo(verified.deviceId);
        if (info && info.role === "lector" && Boolean(info.accountId)) {
          ctx = {
            deviceId: info.deviceId,
            role: "lector",
            isMaster: false,
            accountId: info.accountId,
            accountName: info.accountName,
          };
          usedCookieAuth = true;
        }
      }
    }

    if (!ctx) {
      sendPublicUnauth();
      return;
    }

    if (usedCookieAuth && isMutatingMethod(req.method)) {
      if (!requireCsrf(req, res, "public")) return;
    }
    applyCookieSideEffects?.();

    const deviceLimiter = route.kind === "hls" ? publicHlsLimiter : publicApiLimiter;
    const deviceHit = deviceLimiter.consume(ctx.deviceId);
    if (!deviceHit.ok) {
      sendJson(
        res,
        429,
        { error: "Demasiadas peticiones. Espera un momento." },
        { "retry-after": String(deviceHit.retryAfterSec) },
      );
      return;
    }

    if (await routeApi(req, res, url, ctx, "public")) return;
    sendJson(res, 404, { error: "No existe." });
  }

  async function routeApi(
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
    ctx: AuthContext,
    ingress: IngressKind,
  ): Promise<boolean> {
    if (req.method === "GET" && url.pathname === "/v1/me") {
      const payload = ctx.accountId
        ? { role: ctx.role, deviceId: ctx.deviceId, accountId: ctx.accountId, accountName: ctx.accountName ?? null }
        : { role: ctx.role, deviceId: ctx.deviceId };
      sendJson(res, 200, payload);
      return true;
    }
    if (req.method === "GET" && url.pathname === "/v1/stats") {
      sendJson(res, 200, ctx.role === "admin" ? sessions.stats() : sessions.statsForDevice(ctx.deviceId));
      return true;
    }
    if (req.method === "GET" && url.pathname === "/v1/logo") {
      const targetUrl = url.searchParams.get("url") ?? "";
      const gone = clientGone(req, res);
      const result = await logoProxy.fetchLogo(ctx.deviceId, targetUrl, gone);
      if (gone.aborted || res.writableEnded) return true;
      if (!result.ok) {
        const extraHeaders = result.retryAfterSec
          ? { "retry-after": String(result.retryAfterSec) }
          : undefined;
        sendJson(res, result.status, { error: result.error, code: result.code }, extraHeaders);
        return true;
      }
      res.writeHead(200, {
        "content-type": result.mime,
        "content-length": result.body.byteLength,
        "cache-control": "private, max-age=86400",
        "x-content-type-options": "nosniff",
      });
      res.end(result.body);
      return true;
    }
    if (req.method === "POST" && url.pathname === "/v1/pairing") {
      if (!requireAdmin(ctx, res)) return true;
      sendJson(res, 410, {
        error: "El emparejamiento por código de 6 dígitos ha sido retirado. Usa Cuentas e invitaciones o Vincular TV.",
        code: "legacy_pairing_retired",
      });
      return true;
    }
    if (req.method === "POST" && url.pathname === "/v1/device-flow/approve") {
      await handleDeviceFlowApprove(req, res, ctx);
      return true;
    }
    if (req.method === "GET" && url.pathname === "/v1/devices") {
      if (!requireAdmin(ctx, res)) return true;
      sendJson(res, 200, { devices: authStore.listDevices() });
      return true;
    }
    const devicePurgeMatch = /^\/v1\/devices\/([^/]+)\/purge$/.exec(url.pathname);
    if (req.method === "DELETE" && devicePurgeMatch?.[1]) {
      if (!requireAdmin(ctx, res)) return true;
      const result = authStore.purgeDevice(devicePurgeMatch[1]);
      if (!result.ok) {
        sendJson(res, result.status, { error: result.error, code: result.code });
        return true;
      }
      publicApiLimiter.deleteKey(devicePurgeMatch[1]);
      publicHlsLimiter.deleteKey(devicePurgeMatch[1]);
      sendJson(res, 200, { ok: true, purged: true });
      return true;
    }
    const deviceMatch = /^\/v1\/devices\/([^/]+)$/.exec(url.pathname);
    if (req.method === "PATCH" && deviceMatch?.[1]) {
      if (!requireAdmin(ctx, res)) return true;
      const body = await readJson(req);
      const patch = parseDevicePatch(body);
      const result = authStore.updateDevice(deviceMatch[1], patch, { allowLastAdmin: ctx.isMaster });
      if (!result.ok) {
        sendJson(res, result.status, { error: result.error });
        return true;
      }
      sendJson(res, 200, { device: result.device });
      return true;
    }
    if (req.method === "DELETE" && deviceMatch?.[1]) {
      if (!requireAdmin(ctx, res)) return true;
      const result = authStore.revokeDevice(
        deviceMatch[1],
        new Date(config.clock.now()).toISOString(),
        { allowLastAdmin: ctx.isMaster },
      );
      if (!result.ok) {
        sendJson(res, result.status, { error: result.error });
        return true;
      }
      abortStreamsForDevice(deviceMatch[1]);
      await sessions.releaseDevice(deviceMatch[1]);
      publicApiLimiter.deleteKey(deviceMatch[1]);
      publicHlsLimiter.deleteKey(deviceMatch[1]);
      sendJson(res, 200, { ok: true });
      return true;
    }
    if (req.method === "GET" && url.pathname === "/v1/accounts") {
      if (!requireAdmin(ctx, res)) return true;
      sendJson(res, 200, { accounts: authStore.listAccounts() });
      return true;
    }
    if (req.method === "POST" && url.pathname === "/v1/accounts") {
      if (!requireAdmin(ctx, res)) return true;
      const body = await readJson(req);
      const name = normalizeAccountName(body.name);
      if (!name) throw new HttpError(400, "El nombre de la cuenta debe tener entre 1 y 80 caracteres.");
      const account = authStore.createAccount(name, new Date(config.clock.now()).toISOString());
      sendJson(res, 201, { account });
      return true;
    }
    const accountInvitesMatch = /^\/v1\/accounts\/([^/]+)\/invites$/.exec(url.pathname);
    if (accountInvitesMatch?.[1]) {
      if (!requireAdmin(ctx, res)) return true;
      const accountId = accountInvitesMatch[1];
      if (!isUuid(accountId)) throw new HttpError(400, "Identificador de cuenta no válido.");
      if (req.method === "GET") {
        const invites = authStore.listInvites(accountId);
        if (!invites) throw new HttpError(404, "No existe esa cuenta.");
        sendJson(res, 200, { invites });
        return true;
      }
      if (req.method === "POST") {
        const body = await readJson(req);
        let ttlHours = config.inviteTtlHours;
        if (body.ttlHours !== undefined) {
          if (
            typeof body.ttlHours !== "number" ||
            !Number.isInteger(body.ttlHours) ||
            body.ttlHours < 1 ||
            body.ttlHours > 72
          ) {
            throw new HttpError(400, "ttlHours debe ser un entero entre 1 y 72.");
          }
          ttlHours = body.ttlHours;
        }
        const now = config.clock.now();
        const createdAtIso = new Date(now).toISOString();
        const expiresAtIso = new Date(now + ttlHours * 3_600_000).toISOString();
        const created = authStore.createInvite(accountId, createdAtIso, expiresAtIso);
        if (!created.ok) {
          sendJson(res, created.status, { error: created.error });
          return true;
        }
        sendJson(res, 201, {
          invite: created.invite,
          token: created.token,
          inviteFragment: `#invite=${encodeURIComponent(created.token)}`,
        });
        return true;
      }
    }
    const accountPurgeMatch = /^\/v1\/accounts\/([^/]+)\/purge$/.exec(url.pathname);
    if (req.method === "DELETE" && accountPurgeMatch?.[1]) {
      if (!requireAdmin(ctx, res)) return true;
      const accountId = accountPurgeMatch[1];
      if (!isUuid(accountId)) throw new HttpError(400, "Identificador de cuenta no válido.");
      const result = authStore.purgeAccount(accountId);
      if (!result.ok) {
        sendJson(res, result.status, { error: result.error, code: result.code });
        return true;
      }
      for (const deviceId of result.purgedDeviceIds) {
        publicApiLimiter.deleteKey(deviceId);
        publicHlsLimiter.deleteKey(deviceId);
      }
      sendJson(res, 200, {
        ok: true,
        purged: true,
        purgedDevices: result.purgedDevices,
        purgedInvites: result.purgedInvites,
      });
      return true;
    }
    const accountMatch = /^\/v1\/accounts\/([^/]+)$/.exec(url.pathname);
    if (req.method === "DELETE" && accountMatch?.[1]) {
      if (!requireAdmin(ctx, res)) return true;
      const accountId = accountMatch[1];
      if (!isUuid(accountId)) throw new HttpError(400, "Identificador de cuenta no válido.");
      const result = authStore.revokeAccount(accountId, new Date(config.clock.now()).toISOString());
      if (!result.ok) {
        sendJson(
          res,
          result.status,
          "code" in result ? { error: result.error, code: result.code } : { error: result.error },
        );
        return true;
      }
      abortStreamsForAccount(accountId);
      for (const deviceId of result.revokedDeviceIds) {
        abortStreamsForDevice(deviceId);
        publicApiLimiter.deleteKey(deviceId);
        publicHlsLimiter.deleteKey(deviceId);
        await sessions.releaseDevice(deviceId);
      }
      sendJson(res, 200, { ok: true, revokedDevices: result.revokedDeviceIds.length });
      return true;
    }
    const inviteMatch = /^\/v1\/invites\/([^/]+)$/.exec(url.pathname);
    if (req.method === "DELETE" && inviteMatch?.[1]) {
      if (!requireAdmin(ctx, res)) return true;
      const inviteId = inviteMatch[1];
      if (!isUuid(inviteId)) throw new HttpError(400, "Identificador de invitación no válido.");
      const result = authStore.revokeInvite(inviteId, new Date(config.clock.now()).toISOString());
      if (!result.ok) {
        sendJson(res, result.status, { error: result.error });
        return true;
      }
      sendJson(res, 200, { ok: true });
      return true;
    }
    if (req.method === "GET" && url.pathname === "/v1/catalog") {
      sendJson(res, 200, await health.readCatalog());
      return true;
    }
    if (req.method === "POST" && url.pathname === "/v1/catalog/check") {
      if (!requireAdmin(ctx, res)) return true;
      const body = await readJson(req);
      const input = parseCatalogCheckRequest(body);
      if (input.mode === "real") {
        if (sessions.stats().activeSessions > 0) {
          sendJson(res, 409, {
            error: "No se puede ejecutar la comprobación real mientras haya sesiones de reproducción activas.",
            code: "catalog_check_playback_active",
          });
          return true;
        }
        if (catalogChecker.isRunning()) {
          sendJson(res, 409, {
            error: "Ya hay una comprobación del catálogo en curso.",
            code: "catalog_check_in_progress",
          });
          return true;
        }
        const rate = consumeRealCatalogCheck(ctx.deviceId);
        if (!rate.ok) {
          sendJson(res, 429, {
            error: "Demasiadas comprobaciones reales del catálogo. Espera un momento.",
            code: "catalog_check_real_rate_limit",
          }, {
            "retry-after": String(rate.retryAfterSec),
          });
          return true;
        }
      }
      const result = await catalogChecker.check(input);
      sendJson(res, 200, result);
      return true;
    }
    if (req.method === "POST" && url.pathname === "/v1/channels") {
      if (!requireAdmin(ctx, res)) return true;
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
      if (!requireAdmin(ctx, res)) return true;
      const body = await readJson(req);
      const text = stringField(body.text);
      const groups = parseOptionalGroups(body.groups);
      validateM3uImport(text, { groups });
      const value = await mutateCatalog((current) => {
        const imported = importM3u(current, text, { groups });
        return { catalog: imported.catalog, value: imported };
      });
      sendJson(res, 200, value);
      return true;
    }
    if (req.method === "GET" && url.pathname === "/v1/m3u-sources") {
      if (!requireAdmin(ctx, res)) return true;
      sendJson(res, 200, { sources: await m3uSources.list() });
      return true;
    }
    if (req.method === "POST" && url.pathname === "/v1/m3u-sources") {
      if (!requireAdmin(ctx, res)) return true;
      const body = await readJson(req);
      const input = parseUpsertM3uSource(body);
      const source = await m3uSources.create(input);
      sendJson(res, 201, { source });
      return true;
    }
    const m3uSourceRefresh = /^\/v1\/m3u-sources\/([^/]+)\/refresh$/.exec(url.pathname);
    if (req.method === "POST" && m3uSourceRefresh?.[1]) {
      if (!requireAdmin(ctx, res)) return true;
      const sourceId = m3uSourceRefresh[1];
      if (!isUuid(sourceId)) throw new HttpError(400, "Identificador de fuente M3U no válido.");
      const result = await m3uSources.refresh(sourceId);
      sendJson(res, 200, result);
      return true;
    }
    const m3uSourceMatch = /^\/v1\/m3u-sources\/([^/]+)$/.exec(url.pathname);
    if (m3uSourceMatch?.[1]) {
      const sourceId = m3uSourceMatch[1];
      if (req.method === "PUT") {
        if (!requireAdmin(ctx, res)) return true;
        if (!isUuid(sourceId)) throw new HttpError(400, "Identificador de fuente M3U no válido.");
        const body = await readJson(req);
        const input = parseUpsertM3uSource(body);
        const source = await m3uSources.update(sourceId, input);
        sendJson(res, 200, { source });
        return true;
      }
      if (req.method === "DELETE") {
        if (!requireAdmin(ctx, res)) return true;
        if (!isUuid(sourceId)) throw new HttpError(400, "Identificador de fuente M3U no válido.");
        await m3uSources.remove(sourceId);
        sendJson(res, 200, { ok: true });
        return true;
      }
    }
    if (req.method === "POST" && url.pathname === "/v1/sessions") {
      const rate = consumeSessionOpen(ctx.deviceId);
      if (!rate.ok) {
        sendJson(res, 429, {
          error: "Demasiadas aperturas de sesión. Espera un momento.",
          code: "session_open_rate",
        }, {
          "retry-after": String(rate.retryAfterSec),
        });
        return true;
      }
      const body = await readJson(req);
      const aceId = firstString(body.aceId, body.acestreamId);
      if (ctx.role === "lector") {
        const normalized = normalizeAceId(aceId);
        if (!normalized) {
          throw new HttpError(400, "El identificador tiene que ser 40 caracteres hexadecimales.");
        }
        const catalog = await health.readCatalog();
        if (!catalogHasAceId(catalog, normalized)) {
          throw new HttpError(403, "Ese canal no está en el catálogo.");
        }
      }
      const session = await sessions.open(aceId, {
        deviceId: ctx.deviceId,
        role: ctx.role,
        accountId: ctx.accountId ?? null,
      });
      appendSetCookie(res, issueHlsCookie(req, ctx.deviceId, ingress));
      sendJson(res, 201, session);
      return true;
    }
    if (req.method === "DELETE" && url.pathname === "/v1/hls/auth") {
      appendSetCookie(res, clearHlsSetCookie(secureCookieFor(req, ingress)));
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
      if (!requireAdmin(ctx, res)) return true;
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
      if (!requireAdmin(ctx, res)) return true;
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
      if (!requireAdmin(ctx, res)) return true;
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
      if (!requireAdmin(ctx, res)) return true;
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
      if (!requireAdmin(ctx, res)) return true;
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
        if (!requireAdmin(ctx, res)) return true;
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
        if (!requireAdmin(ctx, res)) return true;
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
      const throttle = healthReportThrottle.tryConsume(ctx.deviceId, sourceId);
      if (!throttle.ok) {
        sendJson(res, 429, { error: "Demasiados informes de salud." }, {
          "retry-after": String(throttle.retryAfterSec),
        });
        return true;
      }
      const value = await health.reportSource(sourceId, input.ok);
      sendJson(res, 200, value);
      return true;
    }

    const source = /^\/v1\/sources\/([^/]+)$/.exec(url.pathname);
    if (source?.[1]) {
      const sourceId = source[1];
      if (req.method === "PATCH") {
        if (!requireAdmin(ctx, res)) return true;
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
        if (!requireAdmin(ctx, res)) return true;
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
      const session = requireSessionAccess(sessionStat[1], ctx);
      const statResult = await engine.stat(session.handle);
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
      const session = sessions.get(releaseViewer[1]);
      if (!session) throw new HttpError(404, "No está ese espectador.");
      if (ctx.role !== "admin") {
        const owner = session.viewerOwners.get(releaseViewer[2]);
        if (!owner) throw new HttpError(404, "No está ese espectador.");
        if (owner !== ctx.deviceId) throw new HttpError(403, "No puedes liberar ese espectador.");
      }
      await sessions.release(releaseViewer[1], releaseViewer[2]);
      sendJson(res, 200, { ok: true });
      return true;
    }

    const forceSession = /^\/v1\/sessions\/([^/]+)$/.exec(url.pathname);
    if (req.method === "DELETE" && forceSession?.[1]) {
      if (!requireAdmin(ctx, res)) return true;
      if (!isUuid(forceSession[1])) throw new HttpError(404, "No hay esa sesión.");
      await sessions.forceStop(forceSession[1]);
      sendJson(res, 200, { ok: true });
      return true;
    }

    const manifest = /^\/v1\/hls\/([^/]+)\/index\.m3u8$/.exec(url.pathname);
    if (req.method === "GET" && manifest?.[1]) {
      if (!isUuid(manifest[1])) throw new HttpError(404, "No hay esa sesión.");
      await proxyManifest(req, res, manifest[1], ctx, ingress);
      return true;
    }
    const media = /^\/v1\/hls\/([^/]+)\/media$/.exec(url.pathname);
    if (req.method === "GET" && media?.[1]) {
      if (!isUuid(media[1])) throw new HttpError(404, "No hay esa sesión.");
      await proxyMedia(req, res, media[1], url, ctx);
      return true;
    }
    return false;
  }

  async function proxyManifest(
    req: IncomingMessage,
    res: ServerResponse,
    sessionId: string,
    ctx: AuthContext,
    ingress: IngressKind,
  ) {
    requireSessionAccess(sessionId, ctx);
    const session = sessions.get(sessionId);
    if (!session) throw new HttpError(404, "No hay esa sesión.");
    maybeRenewHlsCookie(req, res, ctx.deviceId, ingress);
    const gone = clientGone(req, res);
    const activeStream = registerActiveHlsStream(res, ctx);
    const signal = AbortSignal.any([session.controller.signal, gone, activeStream.controller.signal]);
    try {
      let upstream: EngineResponse;
      try {
        upstream = await awaitWithAbort(
          engine.fetch(session.handle.playbackPath, { signal }),
          signal,
        );
      } catch (error) {
        if (gone.aborted || activeStream.controller.signal.aborted) return;
        if (!isTransientUpstreamFailure(error)) throw error;
        sendRetryLater(res, upstreamFetchRetryReason(error));
        return;
      }
      let text: string;
      try {
        text = await awaitWithAbort(upstream.text(), signal);
      } catch (error) {
        if (gone.aborted || activeStream.controller.signal.aborted) return;
        if (!isTransientUpstreamFailure(error)) throw error;
        sendRetryLater(res, upstreamFetchRetryReason(error));
        return;
      }
      if (upstream.status !== 200 || !text.includes("#EXTM3U")) {
        sendRetryLater(res, manifestRetryReason(upstream.status, text));
        return;
      }
      if (!sessions.beginManifestDelivery(session.sessionId)) {
        throw new HttpError(404, "No hay esa sesión.");
      }
      try {
        const rewritten = rewritePlaylist(text, session.sessionId, session.handle.playbackPath, aceOrigin);
        session.allowPlaylists(rewritten.playlists);
        session.allowSegments(rewritten.segments);
        sessions.markManifestDelivered(session.sessionId);
        res.writeHead(200, {
          "content-type": "application/vnd.apple.mpegurl",
          "cache-control": "no-store",
        });
        res.end(rewritten.body);
      } finally {
        sessions.endManifestDelivery(session.sessionId);
      }
    } finally {
      activeStream.finish();
    }
  }

  async function proxyMedia(
    req: IncomingMessage,
    res: ServerResponse,
    sessionId: string,
    url: URL,
    ctx: AuthContext,
  ) {
    requireSessionAccess(sessionId, ctx);
    const mediaPath = url.searchParams.get("path") ?? "";
    if (!isSafeMediaPath(mediaPath)) throw new HttpError(403, "Ruta no permitida.");
    const session = sessions.touch(sessionId);
    if (!session) throw new HttpError(404, "No hay esa sesión.");
    const normalized = new URL(mediaPath, aceOrigin);
    const normalizedPath = normalized.pathname + normalized.search;
    if (!session.isMediaAllowed(normalizedPath)) throw new HttpError(403, "Ruta no permitida.");

    const gone = clientGone(req, res);
    const activeStream = registerActiveHlsStream(res, ctx);
    const signal = AbortSignal.any([session.controller.signal, gone, activeStream.controller.signal]);
    try {
      let upstream: EngineResponse;
      try {
        upstream = await awaitWithAbort(
          engine.fetch(normalizedPath, {
            signal,
            range: headerOne(req.headers.range),
          }),
          signal,
        );
      } catch (error) {
        if (gone.aborted || activeStream.controller.signal.aborted) return;
        if (!isTransientUpstreamFailure(error)) throw error;
        sendRetryLater(res, upstreamFetchRetryReason(error));
        return;
      }
      const type = upstream.contentType ?? "";
      if (normalizedPath.includes(".m3u8") || /mpegurl/i.test(type)) {
        let text: string;
        try {
          text = await awaitWithAbort(upstream.text(), signal);
        } catch (error) {
          if (gone.aborted || activeStream.controller.signal.aborted) return;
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
        await awaitWithAbort(
          pipeline(Readable.fromWeb(upstream.stream as never), res, { signal }),
          signal,
        );
      } catch (error) {
        if (gone.aborted || session.controller.signal.aborted || activeStream.controller.signal.aborted) return;
        throw error;
      }
    } finally {
      activeStream.finish();
    }
  }

  function closeHttpServer(srv: Server | null): Promise<void> {
    if (!srv || !srv.listening) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      srv.close((error) => (error ? reject(error) : resolve()));
      srv.closeIdleConnections?.();
    });
  }

  return Object.assign(server, {
    publicServer,
    activeHlsStreamCount() {
      return activeHlsStreams.size;
    },
    async shutdown() {
      if (shutdownPromise) return shutdownPromise;
      shutdownPromise = (async () => {
        // 1. Dejar de aceptar nuevas conexiones en ambos listeners antes de limpiar estado.
        const closeServers = Promise.all([
          closeHttpServer(server),
          closeHttpServer(publicServer),
        ]);

        // 2. Abortar streams HLS activos (upstream y respuesta cliente) con timeout acotado.
        const streamDonePromises: Promise<void>[] = [];
        for (const stream of activeHlsStreams) {
          streamDonePromises.push(stream.done);
          stream.controller.abort();
          if (!stream.res.writableEnded) {
            stream.res.destroy();
          }
        }
        if (streamDonePromises.length > 0) {
          await waitWithTimeout(Promise.allSettled(streamDonePromises), shutdownTimeoutMs);
        }

        // 3. Liberar sesiones, fuentes M3U y finalizar cierre de sockets con timeout acotado.
        const serversDrained = waitWithTimeout(closeServers, shutdownTimeoutMs).then((timedOut) => {
          if (timedOut) {
            server.closeAllConnections?.();
            publicServer?.closeAllConnections?.();
          }
        });
        try {
          await Promise.all([sessions.dispose(), m3uSources.dispose(), serversDrained]);
        } finally {
          try {
            await health.dispose();
          } finally {
            authStore.close();
          }
        }
      })();
      return shutdownPromise;
    },
  });
}

function listenServer(srv: Server, host: string, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const onError = (error: Error) => {
      srv.off("listening", onListening);
      reject(error);
    };
    const onListening = () => {
      srv.off("error", onError);
      resolve();
    };
    srv.once("error", onError);
    srv.once("listening", onListening);
    srv.listen(port, host);
  });
}

/**
 * Arranca el listener privado y, si PUBLIC_PORT está configurado, el listener público.
 * Si el segundo bind falla, ejecuta rollback cerrando el listener privado y sus recursos.
 */
export async function startGatewayServers(config: Config, deps: AppDeps = {}): Promise<AppServer> {
  const app = createApp(config, deps);
  try {
    await listenServer(app, config.host, config.port);
    if (config.publicPort !== null && app.publicServer) {
      await listenServer(app.publicServer, config.publicHost, config.publicPort);
    }
    return app;
  } catch (error) {
    await app.shutdown().catch(() => {});
    throw error;
  }
}

function waitWithTimeout(promise: Promise<unknown>, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(true);
    }, Math.max(0, timeoutMs));
    timer.unref();
    void promise.then(
      () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(false);
      },
      () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(false);
      },
    );
  });
}

function sendRetryLater(res: ServerResponse, reason: UpstreamReason) {
  res.writeHead(503, {
    "content-type": "text/plain; charset=utf-8",
    "cache-control": "no-store",
    "retry-after": "1",
    "x-bootleague-upstream-reason": reason,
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
      "img-src 'self' data: blob:",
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

function awaitWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    promise.catch(() => {});
    return Promise.reject(new HttpError(499, "Petición cancelada."));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      promise.catch(() => {});
      reject(new HttpError(499, "Petición cancelada."));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

function readBody(req: IncomingMessage, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let settled = false;
    const cleanup = () => {
      clearTimeout(timer);
      req.off("data", onData);
      req.off("end", onEnd);
      req.off("error", onError);
      req.off("aborted", onAborted);
      req.off("close", onClose);
    };
    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      chunks.length = 0;
      reject(error);
    };
    const onData = (chunk: Buffer) => {
      if (settled) return;
      size += chunk.length;
      if (size > 1_000_000) {
        fail(new HttpError(413, "El cuerpo es demasiado grande."));
        return;
      }
      chunks.push(chunk);
    };
    const onEnd = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(Buffer.concat(chunks).toString("utf8"));
    };
    const onError = (error: unknown) => fail(error);
    const onAborted = () => fail(new HttpError(499, "Petición cancelada."));
    const onClose = () => {
      if (!req.complete) {
        fail(new HttpError(499, "Petición cancelada."));
      }
    };
    const timer = setTimeout(() => {
      fail(new HttpError(408, "Tiempo de espera agotado al leer la petición.", "request_timeout"));
    }, timeoutMs);
    timer.unref?.();
    req.on("data", onData);
    req.on("end", onEnd);
    req.on("error", onError);
    req.on("aborted", onAborted);
    req.on("close", onClose);
  });
}

async function readJsonWithTimeout(
  req: IncomingMessage,
  timeoutMs: number,
): Promise<Record<string, unknown>> {
  const text = await readBody(req, timeoutMs);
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

function isLoopbackAddress(addr: string | undefined): boolean {
  return addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1";
}

export function pairingClientKey(req: IncomingMessage): string {
  const remote = req.socket.remoteAddress ?? "unknown";
  if (isLoopbackAddress(remote)) {
    const tsLogin = headerOne(req.headers["tailscale-user-login"])?.trim().toLowerCase();
    if (tsLogin) return `ts:${tsLogin}`;
  }
  return remote;
}
