import type {
  AddChannelSourceRequest,
  AddChannelSourceResponse,
  Catalog,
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
  ReorderSourcesResponse,
  ReportSourceHealthResponse,
  SessionResponse,
  SessionStatResponse,
  SessionTelemetry,
  UpdateChannelRequest,
  UpdateChannelResponse,
  UpdateSourceRequest,
  UpdateSourceResponse,
} from "@bootlyga/domain";

export type { SessionResponse, SessionStatResponse, SessionTelemetry };

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = "ApiError";
  }
}

export function createApi(token: string) {
  async function send<T>(path: string, init?: RequestInit): Promise<T> {
    const headers = new Headers(init?.headers);
    headers.set("authorization", `Bearer ${token}`);
    if (init?.body) headers.set("content-type", "application/json");
    const response = await fetch(path, { ...init, headers, credentials: "same-origin" });
    const text = await response.text();
    const data = text ? JSON.parse(text) as { error?: string } : {};
    if (!response.ok) throw new ApiError(data.error ?? "La petición ha fallado.", response.status);
    return data as T;
  }

  return {
    catalog: () => send<Catalog>("/v1/catalog"),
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
    importM3u: (text: string) =>
      send<ImportM3uResponse>("/v1/import/m3u", { method: "POST", body: JSON.stringify({ text }) }),
    listEvents: (query: ListEventsQuery = {}) => {
      const params = new URLSearchParams();
      if (query.from) params.set("from", query.from);
      if (query.to) params.set("to", query.to);
      if (query.sport) params.set("sport", query.sport);
      const qs = params.toString();
      return send<ListEventsResponse>(qs ? `/v1/events?${qs}` : "/v1/events");
    },
    createEvent: (input: CreateEventRequest) =>
      send<CreateEventResponse>("/v1/events", { method: "POST", body: JSON.stringify(input) }),
    importEvents: (input: ImportEventsRequest) =>
      send<ImportEventsResponse>("/v1/events/import", {
        method: "POST",
        body: JSON.stringify(input),
      }),
    removeEvent: (eventId: string) =>
      send<DeleteEventResponse>(`/v1/events/${eventId}`, { method: "DELETE" }),
    open: (aceId: string) =>
      send<SessionResponse>("/v1/sessions", { method: "POST", body: JSON.stringify({ aceId }) }),
    clearHlsAuth: () =>
      send<{ ok: boolean }>("/v1/hls/auth", { method: "DELETE" }),
    sessionStat: (sessionId: string) =>
      send<SessionStatResponse>(`/v1/sessions/${sessionId}/stat`),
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
