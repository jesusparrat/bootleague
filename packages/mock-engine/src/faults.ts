import type { IncomingMessage } from "node:http";

export type FaultSnapshot = {
  manifestLatencyMs: number;
  segmentLatencyMs: number;
  manifestHttpStatus: number | null;
  segmentHttpStatus: number | null;
  stopLatencyMs: number;
  stopHttpStatus: number | null;
  frozenPlaylistReads: number;
  omitExtM3uReads: number;
};

const ENV_KEYS = {
  manifestLatencyMs: "MOCK_FAULT_MANIFEST_LATENCY_MS",
  segmentLatencyMs: "MOCK_FAULT_SEGMENT_LATENCY_MS",
  manifestHttpStatus: "MOCK_FAULT_MANIFEST_HTTP_STATUS",
  segmentHttpStatus: "MOCK_FAULT_SEGMENT_HTTP_STATUS",
  stopLatencyMs: "MOCK_FAULT_STOP_LATENCY_MS",
  stopHttpStatus: "MOCK_FAULT_STOP_HTTP_STATUS",
  frozenPlaylistReads: "MOCK_FAULT_FROZEN_PLAYLIST_READS",
  omitExtM3uReads: "MOCK_FAULT_OMIT_EXTM3U_READS",
} as const;

const HEADER_KEYS: Record<keyof FaultSnapshot, string> = {
  manifestLatencyMs: "x-mock-fault-manifest-latency-ms",
  segmentLatencyMs: "x-mock-fault-segment-latency-ms",
  manifestHttpStatus: "x-mock-fault-manifest-http-status",
  segmentHttpStatus: "x-mock-fault-segment-http-status",
  stopLatencyMs: "x-mock-fault-stop-latency-ms",
  stopHttpStatus: "x-mock-fault-stop-http-status",
  frozenPlaylistReads: "x-mock-fault-frozen-playlist-reads",
  omitExtM3uReads: "x-mock-fault-omit-extm3u-reads",
};

const QUERY_KEYS: Record<keyof FaultSnapshot, string> = {
  manifestLatencyMs: "mock_fault_manifest_latency_ms",
  segmentLatencyMs: "mock_fault_segment_latency_ms",
  manifestHttpStatus: "mock_fault_manifest_http_status",
  segmentHttpStatus: "mock_fault_segment_http_status",
  stopLatencyMs: "mock_fault_stop_latency_ms",
  stopHttpStatus: "mock_fault_stop_http_status",
  frozenPlaylistReads: "mock_fault_frozen_playlist_reads",
  omitExtM3uReads: "mock_fault_omit_extm3u_reads",
};

export function emptyFaults(): FaultSnapshot {
  return {
    manifestLatencyMs: 0,
    segmentLatencyMs: 0,
    manifestHttpStatus: null,
    segmentHttpStatus: null,
    stopLatencyMs: 0,
    stopHttpStatus: null,
    frozenPlaylistReads: 0,
    omitExtM3uReads: 0,
  };
}

export function faultsEnabled(faults: FaultSnapshot): boolean {
  return (
    faults.manifestLatencyMs > 0
    || faults.segmentLatencyMs > 0
    || faults.manifestHttpStatus !== null
    || faults.segmentHttpStatus !== null
    || faults.stopLatencyMs > 0
    || faults.stopHttpStatus !== null
    || faults.frozenPlaylistReads > 0
    || faults.omitExtM3uReads > 0
  );
}

function readNonNegativeInt(raw: string | undefined): number | null {
  if (raw === undefined || raw.trim() === "") return null;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) return null;
  return Math.floor(value);
}

function readHttpStatus(raw: string | undefined): number | null {
  const value = readNonNegativeInt(raw);
  if (value === null) return null;
  if (value === 503 || value === 504) return value;
  return null;
}

function layerFaults(base: FaultSnapshot, patch: Partial<FaultSnapshot>): FaultSnapshot {
  const next = { ...base };
  for (const key of Object.keys(patch) as (keyof FaultSnapshot)[]) {
    const value = patch[key];
    if (value === undefined || value === null) continue;
    if (key.endsWith("HttpStatus")) {
      if (value === 503 || value === 504) next[key] = value as never;
      continue;
    }
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
      next[key] = Math.floor(value) as never;
    }
  }
  return next;
}

export function faultsFromEnv(env: NodeJS.ProcessEnv = process.env): FaultSnapshot {
  const faults = emptyFaults();
  const manifestLatency = readNonNegativeInt(env[ENV_KEYS.manifestLatencyMs]);
  if (manifestLatency !== null) faults.manifestLatencyMs = manifestLatency;
  const segmentLatency = readNonNegativeInt(env[ENV_KEYS.segmentLatencyMs]);
  if (segmentLatency !== null) faults.segmentLatencyMs = segmentLatency;
  const manifestStatus = readHttpStatus(env[ENV_KEYS.manifestHttpStatus]);
  if (manifestStatus !== null) faults.manifestHttpStatus = manifestStatus;
  const segmentStatus = readHttpStatus(env[ENV_KEYS.segmentHttpStatus]);
  if (segmentStatus !== null) faults.segmentHttpStatus = segmentStatus;
  const stopLatency = readNonNegativeInt(env[ENV_KEYS.stopLatencyMs]);
  if (stopLatency !== null) faults.stopLatencyMs = stopLatency;
  const stopStatus = readHttpStatus(env[ENV_KEYS.stopHttpStatus]);
  if (stopStatus !== null) faults.stopHttpStatus = stopStatus;
  const frozenReads = readNonNegativeInt(env[ENV_KEYS.frozenPlaylistReads]);
  if (frozenReads !== null) faults.frozenPlaylistReads = frozenReads;
  const omitReads = readNonNegativeInt(env[ENV_KEYS.omitExtM3uReads]);
  if (omitReads !== null) faults.omitExtM3uReads = omitReads;
  return faults;
}

function faultsFromHeaders(headers: IncomingMessage["headers"]): Partial<FaultSnapshot> {
  const patch: Partial<FaultSnapshot> = {};
  for (const key of Object.keys(HEADER_KEYS) as (keyof FaultSnapshot)[]) {
    const headerName = HEADER_KEYS[key];
    const raw = headers[headerName];
    if (typeof raw !== "string") continue;
    if (key.endsWith("HttpStatus")) {
      const status = readHttpStatus(raw);
      if (status !== null) patch[key] = status;
    } else {
      const value = readNonNegativeInt(raw);
      if (value !== null) patch[key] = value;
    }
  }
  return patch;
}

function faultsFromQuery(params: URLSearchParams): Partial<FaultSnapshot> {
  const patch: Partial<FaultSnapshot> = {};
  for (const key of Object.keys(QUERY_KEYS) as (keyof FaultSnapshot)[]) {
    const raw = params.get(QUERY_KEYS[key]);
    if (raw === null) continue;
    if (key.endsWith("HttpStatus")) {
      const status = readHttpStatus(raw);
      if (status !== null) patch[key] = status;
    } else {
      const value = readNonNegativeInt(raw);
      if (value !== null) patch[key] = value;
    }
  }
  return patch;
}

export function resolveFaults(
  req: IncomingMessage,
  url: URL,
  envFaults: FaultSnapshot,
): FaultSnapshot {
  let faults = envFaults;
  faults = layerFaults(faults, faultsFromHeaders(req.headers));
  faults = layerFaults(faults, faultsFromQuery(url.searchParams));
  return faults;
}

export async function applyLatency(ms: number): Promise<void> {
  if (ms <= 0) return;
  await new Promise<void>((resolve) => setTimeout(resolve, ms));
}