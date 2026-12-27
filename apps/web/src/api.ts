import type {
  AddChannelSourceRequest,
  AddChannelSourceResponse,
  Catalog,
  CatalogCheckRequest,
  CatalogCheckResponse,
  CreateChannelResponse,
  CreateEventRequest,
  CreateEventResponse,
  DeleteEventResponse,
  DeleteSourceResponse,
  ImportEventsRequest,
  ImportEventsResponse,
  ImportM3uResponse,
  ListEventsQuery,
  ListEventsResponse,
  ListM3uSourcesResponse,
  M3uSourceResponse,
  RefreshM3uSourceResponse,
  ReorderSourcesResponse,
  ReportSourceHealthResponse,
  SessionResponse,
  SessionStatResponse,
  SessionTelemetry,
  UpdateChannelRequest,
  UpdateChannelResponse,
  UpdateSourceRequest,
  UpdateSourceResponse,
  UpsertM3uSourceRequest,
} from "@bootleague/domain";

import {
  DEFAULT_REQUEST_TIMEOUT_MS,
  fetchWithTimeout,
  isTimeoutError,
  isTransientStatus,
  READ_RETRY_DELAYS_MS,
  retryTransient,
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
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export type PairingCode = { code: string; expiresAt: string };

export type MeResponse = { role: "admin" | "lector"; deviceId: string };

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
};

const READ_TIMEOUT_MS = 12_000;
const STAT_TIMEOUT_MS = 10_000;
const LONG_OP_TIMEOUT_MS = 45_000;
const CATALOG_CHECK_TIMEOUT_MS = 120_000;

export async function createPairingCode(token: string): Promise<PairingCode> {
  let response: Response;
  try {
    response = await fetchWithTimeout(
      (input, init) => fetch(input, init),
      "/v1/pairing",
      {
        method: "POST",
        headers: { authorization: `Bearer ${token}` },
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
  let data: Partial<PairingCode> & { error?: string } = {};
  try {
    data = text ? JSON.parse(text) as typeof data : {};
  } catch {
    data = {};
  }
  if (response.status === 201 && data.code && data.expiresAt) {
    return { code: data.code, expiresAt: data.expiresAt };
  }
  throw new ApiError(
    response.status === 404 ? "Este servidor todavía no admite códigos." : data.error ?? "No se ha podido crear el código.",
    response.status,
  );
}

export async function redeemPairingCode(code: string, name?: string): Promise<string> {
  let response: Response;
  const payload: { code: string; name?: string } = { code };
  const trimmedName = typeof name === "string" ? name.trim() : "";
  if (trimmedName) payload.name = trimmedName;
  try {
    response = await fetchWithTimeout(
      (input, init) => fetch(input, init),
      "/v1/pairing/redeem",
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
  let data: { token?: string; error?: string } = {};
  try {
    data = text ? JSON.parse(text) as typeof data : {};
  } catch {
    data = {};
  }
  if (response.ok && data.token) return data.token;
  throw new ApiError(pairingErrorMessage(response.status, data.error), response.status);
}

export function pairingErrorMessage(status: number, error?: string): string {
  if (status === 400 || error === "invalid_code") return "El código debe tener 6 dígitos.";
  if (status === 401 || error === "pairing_invalid_or_expired") return "El código no vale o ha caducado.";
  if (status === 429 || error === "too_many_attempts") return "Demasiados intentos. Espera un poco y prueba de nuevo.";
  if (status === 404) return "Este servidor todavía no admite códigos.";
  return "No se ha podido canjear el código.";
}

type SendOptions = {
  timeoutMs?: number;
  retryTransient?: boolean;
};

export function createApi(token: string, options: CreateApiOptions = {}) {
  const fetchImpl: FetchLike = options.fetch ?? ((input, init) => fetch(input, init));
  const retryDelaysMs = options.retryDelaysMs ?? READ_RETRY_DELAYS_MS;

  async function sendOnce<T>(path: string, init?: RequestInit, timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS): Promise<T> {
    const headers = new Headers(init?.headers);
    headers.set("authorization", `Bearer ${token}`);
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
        return error.status === 0 || isTransientStatus(error.status);
      },
    });
  }

  return {
    me: () => send<MeResponse>("/v1/me", undefined, { timeoutMs: READ_TIMEOUT_MS, retryTransient: true }),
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
    open: (aceId: string) =>
      send<SessionResponse>(
        "/v1/sessions",
        { method: "POST", body: JSON.stringify({ aceId }) },
        { timeoutMs: LONG_OP_TIMEOUT_MS },
      ),
    createPairingCode: () => createPairingCode(token),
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
    fetchLogo: async (url: string, signal?: AbortSignal): Promise<Blob> => {
      const response = await fetchImpl(`/v1/logo?url=${encodeURIComponent(url)}`, {
        method: "GET",
        headers: { authorization: `Bearer ${token}` },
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
        throw new ApiError(message, response.status, code);
      }
      return response.blob();
    },
    clearHlsAuth: () =>
      send<{ ok: boolean }>("/v1/hls/auth", { method: "DELETE" }),
    sessionStat: (sessionId: string) =>
      send<SessionStatResult>(`/v1/sessions/${sessionId}/stat`, undefined, { timeoutMs: STAT_TIMEOUT_MS }),
    release: (sessionId: string, playbackId: string) =>
      send<{ ok: boolean }>(`/v1/sessions/${sessionId}/viewers/${playbackId}`, {
        method: "DELETE",
        keepalive: true,
      }),
    reportSourceHealth: async (sourceId: string, ok: boolean): Promise<ReportSourceHealthResponse | null> => {
      try {
        const headers = new Headers();
        headers.set("authorization", `Bearer ${token}`);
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
