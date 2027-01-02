import type {
  AccountRecord,
  AddChannelSourceRequest,
  AddChannelSourceResponse,
  CapabilitiesResponse,
  Catalog,
  CatalogCheckRequest,
  CatalogCheckResponse,
  CreateAccountResponse,
  CreateChannelResponse,
  CreateEventRequest,
  CreateEventResponse,
  CreateInviteResponse,
  DeleteEventResponse,
  DeleteSourceResponse,
  DeviceFlowApproveResponse,
  ImportEventsRequest,
  ImportEventsResponse,
  ImportM3uResponse,
  InviteRecord,
  ListAccountsResponse,
  ListEventsQuery,
  ListEventsResponse,
  ListInvitesResponse,
  ListM3uSourcesResponse,
  M3uSourceResponse,
  PurgeAccountResponse,
  PurgeDeviceResponse,
  RedeemInviteResponse,
  RefreshM3uSourceResponse,
  ReorderSourcesResponse,
  ReportSourceHealthResponse,
  RevokeAccountResponse,
  SessionResponse,
  SessionStatResponse,
  SessionTelemetry,
  UpdateChannelRequest,
  UpdateChannelResponse,
  UpdateSourceRequest,
  UpdateSourceResponse,
  UpsertM3uSourceRequest,
} from "@bootleague/domain";

import { DEFAULT_FAIL_CLOSED_CAPABILITIES, parseCapabilities } from "./capabilities.ts";
import {
  BOOT_RETRY_DELAYS_MS,
  CAPABILITIES_BOOT_CAP_MS,
  DEFAULT_REQUEST_TIMEOUT_MS,
  fetchWithTimeout,
  isRecoverableCapabilitiesStatus,
  isRecoverableLoadStatus,
  isTimeoutError,
  READ_RETRY_DELAYS_MS,
  readRetryAfterSec,
  retryTransient,
  retryWaitMs,
  type FetchLike,
} from "./net-retry.ts";

export type { SessionResponse, SessionStatResponse, SessionTelemetry };

export type StatError = "no_stat_url" | "timeout" | "http_error" | "engine_error";

/** `/stat` con el campo opcional `statError` que añade el gateway (puede faltar). */
export type SessionStatResult = SessionStatResponse & { statError?: StatError | null };

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
    readonly upstreamReason?: string,
    readonly retryAfterSec?: number,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export function parseRetryAfterSec(headerValue: string | null | undefined, nowMs = Date.now()): number | undefined {
  if (!headerValue) return undefined;
  const trimmed = headerValue.trim();
  if (!trimmed) return undefined;
  if (/^\d+$/.test(trimmed)) {
    const secs = Number(trimmed);
    return Number.isFinite(secs) && secs >= 0 ? secs : undefined;
  }
  const targetMs = Date.parse(trimmed);
  if (Number.isNaN(targetMs)) return undefined;
  return Math.max(0, Math.ceil((targetMs - nowMs) / 1000));
}

export type MeResponse = {
  role: "admin" | "lector";
  deviceId: string;
  accountId?: string | null;
  accountName?: string | null;
};

export type { AccountRecord, InviteRecord };

export type DeviceRole = "admin" | "lector";

export type DeviceRecord = {
  id: string;
  name: string;
  role: DeviceRole;
  createdAt: string;
  lastSeenAt: string | null;
  revokedAt: string | null;
};

export type ListDevicesResponse = { devices: DeviceRecord[] };

export type UpdateDeviceRequest = { name?: string; role?: DeviceRole };

export type UpdateDeviceResponse = { device: DeviceRecord };

export type CreateApiOptions = {
  fetch?: FetchLike;
  retryDelaysMs?: readonly number[];
  sleep?: (ms: number) => Promise<void>;
  openTimeoutMs?: number;
  openHardAbortGraceMs?: number;
};

const READ_TIMEOUT_MS = 12_000;
const STAT_TIMEOUT_MS = 10_000;
export const OPEN_SESSION_TIMEOUT_MS = 26_000;
const OPEN_SESSION_HARD_ABORT_GRACE_MS = 15_000;
const LONG_OP_TIMEOUT_MS = 45_000;
const CATALOG_CHECK_TIMEOUT_MS = 120_000;

export type FetchCapabilitiesOptions = {
  retryDelaysMs?: readonly number[];
  sleep?: (ms: number) => Promise<void>;
  maxAttempts?: number;
};

export type LoadCapabilitiesUntilReadyOptions = FetchCapabilitiesOptions & {
  capMs?: number;
  now?: () => number;
  onConnecting?: () => void;
};

export function isRecoverableCapabilitiesError(error: unknown): boolean {
  if (error instanceof ApiError) return isRecoverableCapabilitiesStatus(error.status);
  return error instanceof TypeError;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function fetchCapabilities(
  fetchImpl: FetchLike = (input, init) => fetch(input, init),
  options: FetchCapabilitiesOptions = {},
): Promise<CapabilitiesResponse> {
  const delays = options.retryDelaysMs ?? BOOT_RETRY_DELAYS_MS;
  const sleep = options.sleep ?? defaultSleep;
  const maxAttempts = options.maxAttempts ?? delays.length + 1;
  let attempt = 0;
  let lastError: unknown;
  while (attempt < maxAttempts) {
    attempt += 1;
    try {
      const response = await fetchWithTimeout(
        fetchImpl,
        "/v1/capabilities",
        {
          method: "GET",
          cache: "no-store",
          credentials: "same-origin",
        },
        DEFAULT_REQUEST_TIMEOUT_MS,
      );
      if (response.ok) {
        const text = await response.text();
        try {
          return parseCapabilities(text ? (JSON.parse(text) as unknown) : null);
        } catch {
          return DEFAULT_FAIL_CLOSED_CAPABILITIES;
        }
      }
      const retryAfterSec = parseRetryAfterSec(response.headers.get("retry-after"));
      lastError = new ApiError(
        "No se han podido leer las capacidades del servidor.",
        response.status,
        undefined,
        undefined,
        retryAfterSec,
      );
      if (!isRecoverableLoadStatus(response.status) || attempt >= maxAttempts) {
        throw lastError;
      }
      await sleep(retryWaitMs(delays[attempt - 1] ?? delays[delays.length - 1] ?? 0, retryAfterSec));
    } catch (error) {
      if (error instanceof ApiError && error.status !== 0 && !isRecoverableLoadStatus(error.status)) {
        throw error;
      }
      lastError = error;
      if (attempt >= maxAttempts) {
        if (error instanceof ApiError) throw error;
        throw new ApiError("No se ha podido contactar con el servidor.", 0, "network");
      }
      if (error instanceof ApiError && error.status !== 0) {
        continue;
      }
      const retryAfterSec = error instanceof ApiError ? error.retryAfterSec : undefined;
      await sleep(retryWaitMs(delays[attempt - 1] ?? delays[delays.length - 1] ?? 0, retryAfterSec));
    }
  }
  if (lastError instanceof ApiError) throw lastError;
  throw new ApiError("No se ha podido contactar con el servidor.", 0, "network");
}

/**
 * Reintenta /v1/capabilities solo ante fallos recuperables y con tope de tiempo.
 * Un 4xx permanente o el tope (~60 s) se propagan para mostrar el aviso con Reintentar.
 */
export async function loadCapabilitiesUntilReady(
  fetchImpl: FetchLike = (input, init) => fetch(input, init),
  options: LoadCapabilitiesUntilReadyOptions = {},
): Promise<CapabilitiesResponse> {
  const sleep = options.sleep ?? defaultSleep;
  const now = options.now ?? Date.now;
  const capMs = options.capMs ?? CAPABILITIES_BOOT_CAP_MS;
  const started = now();
  let round = 0;
  let lastError: unknown;
  options.onConnecting?.();
  while (now() - started < capMs) {
    try {
      return await fetchCapabilities(fetchImpl, {
        retryDelaysMs: options.retryDelaysMs,
        sleep,
        maxAttempts: options.maxAttempts,
      });
    } catch (error) {
      lastError = error;
      if (!isRecoverableCapabilitiesError(error)) {
        throw error;
      }
      const remaining = capMs - (now() - started);
      if (remaining <= 0) break;
      const delays = options.retryDelaysMs ?? BOOT_RETRY_DELAYS_MS;
      const delay = delays[Math.min(round, delays.length - 1)] ?? 5_000;
      round += 1;
      options.onConnecting?.();
      await sleep(Math.min(retryWaitMs(delay, readRetryAfterSec(error)), remaining));
    }
  }
  if (lastError instanceof ApiError) throw lastError;
  throw new ApiError("No se ha podido contactar con el servidor.", 0, "network");
}

export function inviteErrorMessage(status: number, code?: string, fallback?: string): string {
  if (status === 400 || code === "invalid_invite") return "El enlace de invitación no es válido.";
  if (status === 401 || code === "invite_invalid_or_expired") {
    return "La invitación no es válida, ya se ha usado o ha caducado.";
  }
  if (status === 403 || code === "csrf_rejected") {
    return "No se ha podido verificar el origen de la petición. Abre el enlace directamente en tu navegador.";
  }
  if (status === 409 || code === "account_device_quota") {
    return "Esta cuenta ya ha alcanzado el límite de dispositivos.";
  }
  if (status === 429 || code === "too_many_attempts") {
    return "Demasiados intentos. Espera unos minutos antes de volver a probar.";
  }
  return fallback || "No se ha podido activar la invitación.";
}

export async function redeemInviteToken(token: string, name?: string): Promise<RedeemInviteResponse> {
  let response: Response;
  const payload: { token: string; name?: string } = { token };
  const trimmedName = typeof name === "string" ? name.trim() : "";
  if (trimmedName) payload.name = trimmedName;
  try {
    response = await fetchWithTimeout(
      (input, init) => fetch(input, init),
      "/v1/invites/redeem",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
        credentials: "same-origin",
      },
      DEFAULT_REQUEST_TIMEOUT_MS,
    );
  } catch (error) {
    if (isTimeoutError(error)) {
      throw new ApiError("El servidor ha tardado demasiado en responder.", 0, "timeout");
    }
    throw new ApiError("No se ha podido contactar con el servidor.", 0, "network");
  }
  const text = await response.text();
  let data: Partial<RedeemInviteResponse> & { error?: string; code?: string } = {};
  try {
    data = text ? JSON.parse(text) as typeof data : {};
  } catch {
    data = {};
  }
  if (response.status === 201 && data.deviceId && data.accountId) {
    return {
      accountId: data.accountId,
      accountName: data.accountName ?? "",
      deviceId: data.deviceId,
      role: "lector",
    };
  }
  throw new ApiError(
    inviteErrorMessage(response.status, data.code, data.error),
    response.status,
    data.code,
  );
}

type SendOptions = {
  timeoutMs?: number;
  retryTransient?: boolean;
};

export function createApi(token: string | null, options: CreateApiOptions = {}) {
  const fetchImpl: FetchLike = options.fetch ?? ((input, init) => fetch(input, init));
  const retryDelaysMs = options.retryDelaysMs ?? READ_RETRY_DELAYS_MS;

  async function sendOnce<T>(path: string, init?: RequestInit, timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS): Promise<T> {
    const headers = new Headers(init?.headers);
    if (token) headers.set("authorization", `Bearer ${token}`);
    if (init?.body) headers.set("content-type", "application/json");
    let response: Response;
    try {
      response = await fetchWithTimeout(
        fetchImpl,
        path,
        { ...init, headers, credentials: "same-origin" },
        timeoutMs,
      );
    } catch (error) {
      if (init?.signal?.aborted) throw error;
      if (isTimeoutError(error)) {
        throw new ApiError("El servidor ha tardado demasiado en responder.", 0, "timeout");
      }
      throw new ApiError("No se ha podido contactar con el servidor.", 0, "network");
    }
    const text = await response.text();
    let data: { error?: string; code?: string } = {};
    try {
      data = text ? JSON.parse(text) as typeof data : {};
    } catch {
      if (response.ok) {
        throw new ApiError("Respuesta no válida del servidor.", response.status, "invalid_json");
      }
    }
    if (!response.ok) {
      throw new ApiError(
        data.error ?? "La petición ha fallado.",
        response.status,
        typeof data.code === "string" ? data.code : undefined,
        response.headers.get("x-bootleague-upstream-reason") ?? undefined,
        parseRetryAfterSec(response.headers.get("retry-after")),
      );
    }
    return data as T;
  }

  async function send<T>(path: string, init?: RequestInit, sendOpts?: SendOptions): Promise<T> {
    const timeoutMs = sendOpts?.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    if (!sendOpts?.retryTransient) {
      return sendOnce<T>(path, init, timeoutMs);
    }
    return retryTransient(() => sendOnce<T>(path, init, timeoutMs), {
      delaysMs: retryDelaysMs,
      sleep: options.sleep,
      shouldRetry: (error) => {
        if (init?.signal?.aborted) return false;
        if (!(error instanceof ApiError)) return false;
        return isRecoverableLoadStatus(error.status);
      },
    });
  }

  function releaseSession(sessionId: string, playbackId: string) {
    return send<{ ok: boolean }>(`/v1/sessions/${sessionId}/viewers/${playbackId}`, {
      method: "DELETE",
      keepalive: true,
    });
  }

  return {
    me: () => send<MeResponse>("/v1/me", undefined, { timeoutMs: READ_TIMEOUT_MS, retryTransient: true }),
    meOnce: () => sendOnce<MeResponse>("/v1/me", undefined, READ_TIMEOUT_MS),
    catalog: () => send<Catalog>("/v1/catalog", undefined, { timeoutMs: READ_TIMEOUT_MS, retryTransient: true }),
    checkCatalog: (input: CatalogCheckRequest = {}) =>
      send<CatalogCheckResponse>(
        "/v1/catalog/check",
        {
          method: "POST",
          body: JSON.stringify(input),
        },
        { timeoutMs: CATALOG_CHECK_TIMEOUT_MS },
      ),
    addChannel: (input: { name: string; group: string; acestreamId: string; quality: string }) =>
      send<CreateChannelResponse>("/v1/channels", { method: "POST", body: JSON.stringify(input) }),
    updateChannel: (channelId: string, input: UpdateChannelRequest) =>
      send<UpdateChannelResponse>(`/v1/channels/${channelId}`, {
        method: "PATCH",
        body: JSON.stringify(input),
      }),
    removeChannel: (id: string) => send<Catalog>(`/v1/channels/${id}`, { method: "DELETE" }),
    addChannelSource: (channelId: string, input: AddChannelSourceRequest) =>
      send<AddChannelSourceResponse>(`/v1/channels/${channelId}/sources`, {
        method: "POST",
        body: JSON.stringify(input),
      }),
    updateSource: (sourceId: string, input: UpdateSourceRequest) =>
      send<UpdateSourceResponse>(`/v1/sources/${sourceId}`, {
        method: "PATCH",
        body: JSON.stringify(input),
      }),
    reorderChannelSources: (channelId: string, sourceIds: string[]) =>
      send<ReorderSourcesResponse>(`/v1/channels/${channelId}/sources/order`, {
        method: "PUT",
        body: JSON.stringify({ sourceIds }),
      }),
    removeSource: (sourceId: string) =>
      send<DeleteSourceResponse>(`/v1/sources/${sourceId}`, { method: "DELETE" }),
    importM3u: (text: string, groups?: string[]) =>
      send<ImportM3uResponse>(
        "/v1/import/m3u",
        {
          method: "POST",
          body: JSON.stringify(groups && groups.length > 0 ? { text, groups } : { text }),
        },
        { timeoutMs: LONG_OP_TIMEOUT_MS },
      ),
    listM3uSources: () =>
      send<ListM3uSourcesResponse>("/v1/m3u-sources", undefined, { timeoutMs: READ_TIMEOUT_MS, retryTransient: true }),
    createM3uSource: (input: UpsertM3uSourceRequest) =>
      send<M3uSourceResponse>("/v1/m3u-sources", { method: "POST", body: JSON.stringify(input) }),
    updateM3uSource: (id: string, input: UpsertM3uSourceRequest) =>
      send<M3uSourceResponse>(`/v1/m3u-sources/${encodeURIComponent(id)}`, {
        method: "PUT",
        body: JSON.stringify(input),
      }),
    removeM3uSource: (id: string) =>
      send<{ ok: boolean }>(`/v1/m3u-sources/${encodeURIComponent(id)}`, { method: "DELETE" }),
    refreshM3uSource: (id: string) =>
      send<RefreshM3uSourceResponse>(
        `/v1/m3u-sources/${encodeURIComponent(id)}/refresh`,
        { method: "POST" },
        { timeoutMs: LONG_OP_TIMEOUT_MS },
      ),
    listEvents: (query: ListEventsQuery = {}) => {
      const params = new URLSearchParams();
      if (query.from) params.set("from", query.from);
      if (query.to) params.set("to", query.to);
      if (query.sport) params.set("sport", query.sport);
      const qs = params.toString();
      return send<ListEventsResponse>(
        qs ? `/v1/events?${qs}` : "/v1/events",
        undefined,
        { timeoutMs: READ_TIMEOUT_MS, retryTransient: true },
      );
    },
    createEvent: (input: CreateEventRequest) =>
      send<CreateEventResponse>("/v1/events", { method: "POST", body: JSON.stringify(input) }),
    importEvents: (input: ImportEventsRequest) =>
      send<ImportEventsResponse>(
        "/v1/events/import",
        {
          method: "POST",
          body: JSON.stringify(input),
        },
        { timeoutMs: LONG_OP_TIMEOUT_MS },
      ),
    removeEvent: (eventId: string) =>
      send<DeleteEventResponse>(`/v1/events/${eventId}`, { method: "DELETE" }),
    open: (aceId: string): Promise<SessionResponse> => {
      const timeoutMs = options.openTimeoutMs ?? OPEN_SESSION_TIMEOUT_MS;
      const graceMs = options.openHardAbortGraceMs ?? OPEN_SESSION_HARD_ABORT_GRACE_MS;
      const hardTimeoutMs = timeoutMs > 0 ? timeoutMs + Math.max(0, graceMs) : 0;
      const request = sendOnce<SessionResponse>(
        "/v1/sessions",
        { method: "POST", body: JSON.stringify({ aceId }) },
        hardTimeoutMs,
      );
      if (timeoutMs <= 0) {
        return request;
      }
      let timedOut = false;
      return new Promise<SessionResponse>((resolve, reject) => {
        const timer = setTimeout(() => {
          timedOut = true;
          reject(new ApiError("El servidor ha tardado demasiado en responder.", 0, "timeout"));
        }, timeoutMs);
        request.then(
          (session) => {
            clearTimeout(timer);
            if (timedOut) {
              void releaseSession(session.sessionId, session.playbackId).catch(() => undefined);
              return;
            }
            resolve(session);
          },
          (error: unknown) => {
            clearTimeout(timer);
            if (timedOut) return;
            reject(error);
          },
        );
      });
    },
    listAccounts: () =>
      send<ListAccountsResponse>("/v1/accounts", undefined, { timeoutMs: READ_TIMEOUT_MS, retryTransient: true }),
    createAccount: (name: string) =>
      send<CreateAccountResponse>("/v1/accounts", { method: "POST", body: JSON.stringify({ name }) }),
    revokeAccount: (id: string) =>
      send<RevokeAccountResponse>(`/v1/accounts/${encodeURIComponent(id)}`, { method: "DELETE" }),
    purgeAccount: (id: string) =>
      send<PurgeAccountResponse>(`/v1/accounts/${encodeURIComponent(id)}/purge`, { method: "DELETE" }),
    createInvite: (accountId: string, ttlHours?: number) =>
      send<CreateInviteResponse>(`/v1/accounts/${encodeURIComponent(accountId)}/invites`, {
        method: "POST",
        body: JSON.stringify(ttlHours !== undefined ? { ttlHours } : {}),
      }),
    listInvites: (accountId: string) =>
      send<ListInvitesResponse>(`/v1/accounts/${encodeURIComponent(accountId)}/invites`, undefined, {
        timeoutMs: READ_TIMEOUT_MS,
        retryTransient: true,
      }),
    revokeInvite: (inviteId: string) =>
      send<{ ok: boolean }>(`/v1/invites/${encodeURIComponent(inviteId)}`, { method: "DELETE" }),
    approveDeviceFlow: (code: string, deviceName?: string, accountId?: string) => {
      const payload: { code: string; deviceName?: string; accountId?: string } = { code };
      const trimmed = typeof deviceName === "string" ? deviceName.trim() : "";
      if (trimmed) payload.deviceName = trimmed;
      const trimmedAccount = typeof accountId === "string" ? accountId.trim() : "";
      if (trimmedAccount) payload.accountId = trimmedAccount;
      return send<DeviceFlowApproveResponse>("/v1/device-flow/approve", {
        method: "POST",
        body: JSON.stringify(payload),
      });
    },
    logout: () =>
      send<{ ok: boolean }>("/v1/auth/logout", { method: "POST" }),
    listDevices: () =>
      send<ListDevicesResponse>("/v1/devices", undefined, { timeoutMs: READ_TIMEOUT_MS, retryTransient: true }),
    updateDevice: (id: string, input: UpdateDeviceRequest) =>
      send<UpdateDeviceResponse>(`/v1/devices/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: JSON.stringify(input),
      }),
    revokeDevice: (id: string) =>
      send<{ ok: boolean }>(`/v1/devices/${encodeURIComponent(id)}`, {
        method: "DELETE",
      }),
    purgeDevice: (id: string) =>
      send<PurgeDeviceResponse>(`/v1/devices/${encodeURIComponent(id)}/purge`, {
        method: "DELETE",
      }),
    fetchLogo: async (url: string, signal?: AbortSignal): Promise<Blob> => {
      const headers = new Headers();
      if (token) headers.set("authorization", `Bearer ${token}`);
      const response = await fetchImpl(`/v1/logo?url=${encodeURIComponent(url)}`, {
        method: "GET",
        headers,
        credentials: "same-origin",
        signal,
      });
      if (!response.ok) {
        let message = "No se ha podido cargar el logo.";
        let code: string | undefined;
        try {
          const data = (await response.json()) as { error?: string; code?: string };
          if (typeof data.error === "string") message = data.error;
          if (typeof data.code === "string") code = data.code;
        } catch {
          // Cuerpo no JSON: conservamos mensaje genérico.
        }
        const retryAfterSec = parseRetryAfterSec(response.headers?.get?.("retry-after"));
        throw new ApiError(message, response.status, code, undefined, retryAfterSec);
      }
      return response.blob();
    },
    clearHlsAuth: () =>
      send<{ ok: boolean }>("/v1/hls/auth", { method: "DELETE" }),
    sessionStat: (sessionId: string) =>
      send<SessionStatResult>(`/v1/sessions/${sessionId}/stat`, undefined, { timeoutMs: STAT_TIMEOUT_MS }),
    release: (sessionId: string, playbackId: string) => releaseSession(sessionId, playbackId),
    reportSourceHealth: async (sourceId: string, ok: boolean): Promise<ReportSourceHealthResponse | null> => {
      try {
        const headers = new Headers();
        if (token) headers.set("authorization", `Bearer ${token}`);
        headers.set("content-type", "application/json");
        const response = await fetch(`/v1/sources/${sourceId}/health`, {
          method: "POST",
          headers,
          body: JSON.stringify({ ok }),
          credentials: "same-origin",
        });
        if (!response.ok) return null;
        return (await response.json()) as ReportSourceHealthResponse;
      } catch {
        // Red caída o endpoint no disponible: no bloqueamos la reproducción.
        return null;
      }
    },
  };
}

export type Api = ReturnType<typeof createApi>;
