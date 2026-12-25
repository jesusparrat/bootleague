import type { SessionTelemetry } from "@bootleague/domain";

export type IncidentCause =
  | "no_peers"
  | "engine_error"
  | "gateway_session_or_auth"
  | "player_error"
  | "unknown";

export type IncidentSource = "api" | "stat" | "hls" | "video" | "manifest" | "native";

export type IncidentInput = {
  source: IncidentSource;
  /** Estado HTTP, si lo hay. */
  status?: number;
  /** Campo `code` del JSON de error del gateway. */
  code?: string;
  /** Cabecera `X-BootLeague-Upstream-Reason`. */
  upstreamReason?: string;
  /** Campo `statError` de `/stat`. */
  statError?: string;
  /** Datos de hls.js. */
  hlsType?: string;
  hlsDetails?: string;
  fatal?: boolean;
  /** Causa ya decidida por quien llama (por ejemplo `no_peers`). */
  cause?: IncidentCause;
  detail?: string;
  now?: number;
  /** Ronda en el momento del fallo; si falta, se usa la ronda global actual. */
  playbackRound?: number;
};

export type Incident = {
  at: number;
  /** Ronda de reproducción en la que se registró (contador monótono de la PWA). */
  playbackRound: number;
  cause: IncidentCause;
  source: IncidentSource;
  status?: number;
  code?: string;
  upstreamReason?: string;
  statError?: string;
  hlsType?: string;
  hlsDetails?: string;
  fatal?: boolean;
  detail: string;
};

export const MAX_INCIDENTS = 20;
export const NO_PEERS_MIN_READINGS = 3;
export const NO_PEERS_WINDOW_MS = 15_000;

const GATEWAY_CODES = new Set(["p2p_capacity", "viewers_capacity"]);

export function classifyIncident(input: IncidentInput): IncidentCause {
  if (input.code && GATEWAY_CODES.has(input.code)) return "gateway_session_or_auth";
  if (input.cause) return input.cause;
  if (input.statError || input.upstreamReason) return "engine_error";
  const status = input.status ?? 0;
  if (status === 401 || status === 403 || status === 404 || status === 429) {
    return "gateway_session_or_auth";
  }
  if (input.source === "api" || input.source === "stat" || input.source === "manifest") {
    if (status >= 500) return "engine_error";
    return "unknown";
  }
  if (input.source === "hls") {
    if (status >= 500) return "engine_error";
    if (input.hlsType === "mediaError") return "player_error";
    if (input.hlsType === "networkError") return "unknown";
    return "player_error";
  }
  return "player_error";
}

/** Quita credenciales, consultas, identificadores Acestream y tokens de un texto libre. */
export function sanitizeDetail(text: string): string {
  return text
    .replace(/https?:\/\/[^\s"')]+/gi, (url) => {
      try {
        return new URL(url).pathname;
      } catch {
        return "[url]";
      }
    })
    .replace(/bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [oculto]")
    .replace(/(token|key|authorization)=([^&\s]+)/gi, "$1=[oculto]")
    .replace(/\b[0-9a-f]{40}\b/gi, "[id]")
    .slice(0, 160);
}

let incidents: Incident[] = [];
let incidentPlaybackRound = 0;
const listeners = new Set<(list: readonly Incident[]) => void>();

export function setIncidentPlaybackRound(round: number): void {
  incidentPlaybackRound = round;
}

export function getIncidentPlaybackRound(): number {
  return incidentPlaybackRound;
}

function notify() {
  const snapshot = getIncidents();
  for (const listener of [...listeners]) listener(snapshot);
}

export function recordIncident(input: IncidentInput): Incident {
  const incident: Incident = {
    at: input.now ?? Date.now(),
    playbackRound: input.playbackRound ?? incidentPlaybackRound,
    cause: classifyIncident(input),
    source: input.source,
    detail: sanitizeDetail(input.detail ?? ""),
  };
  if (input.status !== undefined) incident.status = input.status;
  if (input.code) incident.code = sanitizeDetail(input.code);
  if (input.upstreamReason) incident.upstreamReason = sanitizeDetail(input.upstreamReason);
  if (input.statError) incident.statError = sanitizeDetail(input.statError);
  if (input.hlsType) incident.hlsType = input.hlsType;
  if (input.hlsDetails) incident.hlsDetails = input.hlsDetails;
  if (input.fatal !== undefined) incident.fatal = input.fatal;
  incidents.push(incident);
  if (incidents.length > MAX_INCIDENTS) incidents = incidents.slice(-MAX_INCIDENTS);
  notify();
  return incident;
}

export function getIncidents(): Incident[] {
  return incidents.map((incident) => ({ ...incident }));
}

export function getLastIncident(): Incident | null {
  const last = incidents.at(-1);
  return last ? { ...last } : null;
}

/** Último incidente de la ronda de reproducción indicada (contador monótono). */
export function getLastIncidentSince(round: number): Incident | null {
  if (round <= 0) return null;
  for (let i = incidents.length - 1; i >= 0; i -= 1) {
    const incident = incidents[i];
    if (incident.playbackRound === round) return { ...incident };
  }
  return null;
}

export function clearIncidents(): void {
  incidents = [];
  notify();
}

export function subscribeIncidents(callback: (list: readonly Incident[]) => void): () => void {
  listeners.add(callback);
  return () => {
    listeners.delete(callback);
  };
}

const CAUSE_LABELS: Record<IncidentCause, string> = {
  no_peers: "Sin pares",
  engine_error: "Fallo del motor",
  gateway_session_or_auth: "Sesión o acceso del gateway",
  player_error: "Fallo del reproductor",
  unknown: "Causa sin determinar",
};

export function formatIncidentLabel(incident: Incident): string {
  const base = CAUSE_LABELS[incident.cause];
  const extra = incident.code ?? incident.upstreamReason ?? incident.statError ?? incident.hlsDetails;
  return extra ? `${base} (${extra})` : base;
}

/** Lee `X-BootLeague-Upstream-Reason` de una Response, XHR o cualquier objeto parecido. */
export function readUpstreamReason(details: unknown): string | undefined {
  if (!details || typeof details !== "object") return undefined;
  const candidate = details as {
    headers?: { get?: (name: string) => string | null };
    getResponseHeader?: (name: string) => string | null;
  };
  const name = "X-BootLeague-Upstream-Reason";
  try {
    const value = candidate.headers?.get?.(name) ?? candidate.getResponseHeader?.(name) ?? null;
    return value ? value : undefined;
  } catch {
    return undefined;
  }
}

export type PeersTracker = {
  /** Devuelve true una sola vez por episodio, cuando se confirma la falta de pares. */
  observe(telemetry: SessionTelemetry | null, now: number): boolean;
  reset(): void;
};

export function createPeersTracker(): PeersTracker {
  let zeroReadings: number[] = [];
  let reported = false;
  return {
    observe(telemetry, now) {
      if (!telemetry || telemetry.peers === null) return false;
      const waiting = telemetry.status === "prebuf" || telemetry.status === "dl";
      const downloading = telemetry.speedDown !== null && telemetry.speedDown > 0;
      if (telemetry.peers > 0 || downloading || !waiting) {
        zeroReadings = [];
        reported = false;
        return false;
      }
      zeroReadings.push(now);
      zeroReadings = zeroReadings.filter((at) => now - at <= NO_PEERS_WINDOW_MS);
      if (zeroReadings.length >= NO_PEERS_MIN_READINGS && !reported) {
        reported = true;
        return true;
      }
      return false;
    },
    reset() {
      zeroReadings = [];
      reported = false;
    },
  };
}
