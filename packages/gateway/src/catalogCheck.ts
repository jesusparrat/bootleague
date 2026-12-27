import {
  normalizeAceId,
  type Catalog,
  type CatalogCheckChannelResult,
  type CatalogCheckRequest,
  type CatalogCheckResponse,
  type CatalogCheckSourceResult,
  type CatalogCheckStatus,
  type Channel,
  type Source,
  type SourceKind,
} from "@bootleague/domain";
import type { Clock } from "./clock.ts";
import { HttpError } from "./errors.ts";
import {
  SafeFetchError,
  safeFetchBytes,
  type SafeFetchResolver,
  type SafeFetchTransport,
} from "./safeFetch.ts";

export const MAX_CATALOG_CHECK_CHANNELS = 50;
export const MAX_CATALOG_CHECK_SOURCES = 100;
export const DEFAULT_CATALOG_CHECK_CONCURRENCY = 4;
export const DEFAULT_CATALOG_CHECK_TIMEOUT_MS = 5_000;
export const DEFAULT_HLS_PROBE_MAX_BYTES = 16 * 1024;
export const DEFAULT_HLS_PROBE_MAX_REDIRECTS = 3;

export type SourceProbeResult = {
  status: CatalogCheckStatus;
  latencyMs: number;
  httpStatus: number | null;
  reason: string | null;
};

export type HlsProbeFn = (
  url: string,
  options: { timeoutMs: number },
) => Promise<SourceProbeResult>;

export type AceStreamProbeFn = (
  aceId: string,
  options: { timeoutMs: number; engineState: { ok: boolean; version: string | null } },
) => Promise<SourceProbeResult>;

export type EngineProbeFn = () => Promise<{ ok: boolean; version: string | null }>;

export type CatalogCheckerOptions = {
  readCatalog: () => Promise<Catalog>;
  clock: Clock;
  engineProbe: EngineProbeFn;
  hlsProbe?: HlsProbeFn;
  acestreamProbe?: AceStreamProbeFn;
  concurrency?: number;
  timeoutMs?: number;
  maxChannels?: number;
  maxSources?: number;
  resolver?: SafeFetchResolver;
  transport?: SafeFetchTransport;
};

export type CatalogChecker = {
  isRunning(): boolean;
  check(request?: CatalogCheckRequest): Promise<CatalogCheckResponse>;
};

export function createSafeHlsProbe(options: {
  maxBytes?: number;
  maxRedirects?: number;
  resolver?: SafeFetchResolver;
  transport?: SafeFetchTransport;
} = {}): HlsProbeFn {
  const maxBytes = options.maxBytes ?? DEFAULT_HLS_PROBE_MAX_BYTES;
  const maxRedirects = options.maxRedirects ?? DEFAULT_HLS_PROBE_MAX_REDIRECTS;

  return async (url: string, { timeoutMs }): Promise<SourceProbeResult> => {
    const startedAt = Date.now();
    try {
      const result = await safeFetchBytes(url, {
        allowHttp: true,
        timeoutMs,
        maxBytes,
        maxRedirects,
        resolver: options.resolver,
        transport: options.transport,
      });
      return {
        status: "ok",
        latencyMs: Math.max(0, Date.now() - startedAt),
        httpStatus: result.status,
        reason: null,
      };
    } catch (error) {
      const latencyMs = Math.max(0, Date.now() - startedAt);
      if (error instanceof SafeFetchError) {
        if (error.code === "response_too_large") {
          return {
            status: "ok",
            latencyMs,
            httpStatus: error.status ?? 200,
            reason: "Respuesta truncada al comprobar.",
          };
        }
        if (error.code === "timeout") {
          return {
            status: "timeout",
            latencyMs,
            httpStatus: null,
            reason: "Tiempo de espera agotado.",
          };
        }
        if (error.code === "protocol_not_allowed") {
          return {
            status: "unsupported",
            latencyMs,
            httpStatus: null,
            reason: error.message,
          };
        }
        if (error.code === "http_error") {
          return {
            status: "unreachable",
            latencyMs,
            httpStatus: error.status ?? null,
            reason: `HTTP ${error.status ?? "error"}.`,
          };
        }
        return {
          status: "unreachable",
          latencyMs,
          httpStatus: error.status ?? null,
          reason: error.message,
        };
      }
      return {
        status: "unreachable",
        latencyMs,
        httpStatus: null,
        reason: error instanceof Error ? error.message : "Error de red.",
      };
    }
  };
}

export function createDefaultAceStreamProbe(): AceStreamProbeFn {
  return async (aceId, { engineState }): Promise<SourceProbeResult> => {
    const startedAt = Date.now();
    const normalized = normalizeAceId(aceId);
    const latencyMs = Math.max(0, Date.now() - startedAt);
    if (!normalized) {
      return {
        status: "unsupported",
        latencyMs,
        httpStatus: null,
        reason: "Identificador AceStream no válido (40 caracteres hexadecimales).",
      };
    }
    if (!engineState.ok) {
      return {
        status: "unreachable",
        latencyMs,
        httpStatus: null,
        reason: "El motor AceStream no responde.",
      };
    }
    return {
      status: "ok",
      latencyMs,
      httpStatus: null,
      reason: "Motor alcanzable y hash válido (sin abrir sesión).",
    };
  };
}

function sourceKindOf(source: Source): SourceKind {
  return source.kind === "hls" ? "hls" : "acestream";
}

function aggregateChannelStatus(sources: readonly CatalogCheckSourceResult[]): CatalogCheckStatus {
  if (sources.some((s) => s.status === "ok")) return "ok";
  if (sources.some((s) => s.status === "timeout")) return "timeout";
  if (sources.some((s) => s.status === "unreachable")) return "unreachable";
  return "unsupported";
}

function selectTargets(
  catalog: Catalog,
  channelIds: readonly string[] | undefined,
  maxChannels: number,
  maxSources: number,
): {
  channels: Channel[];
  sourcesByChannel: Map<string, Source[]>;
  totalChannels: number;
  skippedChannels: number;
  totalSources: number;
  checkedSources: number;
  skippedSources: number;
} {
  let matchingChannels: Channel[];
  if (channelIds !== undefined) {
    const wanted = new Set(channelIds);
    matchingChannels = catalog.channels.filter((ch) => wanted.has(ch.id));
  } else {
    matchingChannels = catalog.channels.slice();
  }

  const totalChannels = matchingChannels.length;
  const selectedChannels = matchingChannels.slice(0, maxChannels);
  const skippedChannels = Math.max(0, totalChannels - selectedChannels.length);

  const rawSourcesByChannel = new Map<string, Source[]>();
  let totalSources = 0;
  for (const ch of selectedChannels) {
    const chSources = catalog.sources.filter((s) => s.channelId === ch.id);
    rawSourcesByChannel.set(ch.id, chSources);
    totalSources += chSources.length;
  }

  const sourcesByChannel = new Map<string, Source[]>();
  let remaining = maxSources;
  let checkedSources = 0;
  for (const ch of selectedChannels) {
    const chSources = rawSourcesByChannel.get(ch.id) ?? [];
    if (remaining <= 0) {
      sourcesByChannel.set(ch.id, []);
      continue;
    }
    const slice = chSources.slice(0, remaining);
    sourcesByChannel.set(ch.id, slice);
    remaining -= slice.length;
    checkedSources += slice.length;
  }

  const skippedSources = Math.max(0, totalSources - checkedSources);

  return {
    channels: selectedChannels,
    sourcesByChannel,
    totalChannels,
    skippedChannels,
    totalSources,
    checkedSources,
    skippedSources,
  };
}

async function runWithConcurrency<T>(
  tasks: Array<() => Promise<T>>,
  concurrency: number,
): Promise<T[]> {
  if (tasks.length === 0) return [];
  const results = new Array<T>(tasks.length);
  const limit = Math.max(1, Math.min(concurrency, tasks.length));
  let nextIndex = 0;

  async function worker(): Promise<void> {
    while (true) {
      const idx = nextIndex;
      nextIndex += 1;
      if (idx >= tasks.length) return;
      results[idx] = await tasks[idx]();
    }
  }

  await Promise.all(Array.from({ length: limit }, () => worker()));
  return results;
}

export function createCatalogChecker(options: CatalogCheckerOptions): CatalogChecker {
  const concurrency = options.concurrency ?? DEFAULT_CATALOG_CHECK_CONCURRENCY;
  const timeoutMs = options.timeoutMs ?? DEFAULT_CATALOG_CHECK_TIMEOUT_MS;
  const maxChannels = options.maxChannels ?? MAX_CATALOG_CHECK_CHANNELS;
  const maxSources = options.maxSources ?? MAX_CATALOG_CHECK_SOURCES;
  const hlsProbe = options.hlsProbe ?? createSafeHlsProbe({
    resolver: options.resolver,
    transport: options.transport,
  });
  const acestreamProbe = options.acestreamProbe ?? createDefaultAceStreamProbe();

  let running = false;

  return {
    isRunning() {
      return running;
    },

    async check(request: CatalogCheckRequest = {}): Promise<CatalogCheckResponse> {
      if (running) {
        throw new HttpError(
          409,
          "Ya hay una comprobación del catálogo en curso.",
          "catalog_check_in_progress",
        );
      }

      running = true;
      const startedAtMs = options.clock.now();
      const checkedAt = new Date(startedAtMs).toISOString();

      try {
        const catalog = await options.readCatalog();
        const selection = selectTargets(catalog, request.channelIds, maxChannels, maxSources);

        const flatSources: Source[] = [];
        for (const ch of selection.channels) {
          const list = selection.sourcesByChannel.get(ch.id) ?? [];
          flatSources.push(...list);
        }

        const hasAceStream = flatSources.some((s) => sourceKindOf(s) === "acestream");
        let engineState: { ok: boolean; version: string | null } = { ok: false, version: null };
        if (hasAceStream) {
          try {
            engineState = await options.engineProbe();
          } catch {
            engineState = { ok: false, version: null };
          }
        }

        const tasks = flatSources.map((source) => async (): Promise<CatalogCheckSourceResult> => {
          const kind = sourceKindOf(source);
          if (kind === "hls") {
            const url = typeof source.hlsUrl === "string" ? source.hlsUrl.trim() : "";
            if (!url) {
              return {
                sourceId: source.id,
                channelId: source.channelId,
                kind,
                status: "unsupported",
                latencyMs: 0,
                httpStatus: null,
                reason: "Fuente HLS sin URL.",
              };
            }
            const probe = await hlsProbe(url, { timeoutMs });
            return {
              sourceId: source.id,
              channelId: source.channelId,
              kind,
              ...probe,
            };
          }

          const probe = await acestreamProbe(source.acestreamId, { timeoutMs, engineState });
          return {
            sourceId: source.id,
            channelId: source.channelId,
            kind,
            ...probe,
          };
        });

        const probeResults = await runWithConcurrency(tasks, concurrency);
        const bySourceId = new Map<string, CatalogCheckSourceResult>();
        for (const result of probeResults) {
          bySourceId.set(result.sourceId, result);
        }

        const counts = {
          ok: 0,
          unreachable: 0,
          timeout: 0,
          unsupported: 0,
        };

        const channels: CatalogCheckChannelResult[] = selection.channels.map((ch) => {
          const chSources = (selection.sourcesByChannel.get(ch.id) ?? [])
            .map((s) => bySourceId.get(s.id))
            .filter((r): r is CatalogCheckSourceResult => r !== undefined);
          for (const res of chSources) {
            counts[res.status] += 1;
          }
          return {
            channelId: ch.id,
            name: ch.name,
            status: aggregateChannelStatus(chSources),
            sources: chSources,
          };
        });

        return {
          checkedAt,
          durationMs: Math.max(0, options.clock.now() - startedAtMs),
          channels,
          summary: {
            totalChannels: selection.totalChannels,
            checkedChannels: selection.channels.length,
            skippedChannels: selection.skippedChannels,
            totalSources: selection.totalSources,
            checkedSources: selection.checkedSources,
            skippedSources: selection.skippedSources,
            ...counts,
          },
        };
      } finally {
        running = false;
      }
    },
  };
}
