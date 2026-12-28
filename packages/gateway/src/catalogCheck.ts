import {
  normalizeAceId,
  promoteVerifiedSources,
  type Catalog,
  type CatalogCheckChannelResult,
  type CatalogCheckMode,
  type CatalogCheckRequest,
  type CatalogCheckResponse,
  type CatalogCheckSourceResult,
  type CatalogCheckStatus,
  type Channel,
  type Source,
  type SourceKind,
} from "@bootleague/domain";
import type { Clock } from "./clock.ts";
import type { Engine, PlaybackHandle } from "./engine.ts";
import { HttpError } from "./errors.ts";
import { log } from "./log.ts";
import {
  SafeFetchError,
  safeFetchBytes,
  type SafeFetchResolver,
  type SafeFetchTransport,
} from "./safeFetch.ts";

export const MAX_CATALOG_CHECK_CHANNELS = 50;
export const MAX_CATALOG_CHECK_SOURCES = 100;
export const MAX_REAL_CATALOG_CHECK_SOURCES = 20;
export const DEFAULT_CATALOG_CHECK_CONCURRENCY = 4;
export const REAL_CATALOG_CHECK_CONCURRENCY = 1;
export const DEFAULT_CATALOG_CHECK_TIMEOUT_MS = 5_000;
export const DEFAULT_REAL_CATALOG_CHECK_SOURCE_TIMEOUT_MS = 8_000;
export const DEFAULT_REAL_CATALOG_CHECK_TOTAL_TIMEOUT_MS = 60_000;
export const DEFAULT_REAL_CATALOG_CHECK_RATE_LIMIT = 1;
export const DEFAULT_REAL_CATALOG_CHECK_RATE_WINDOW_MS = 60_000;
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
  mutateCatalog?: <T>(fn: (current: Catalog) => { catalog: Catalog; value: T }) => Promise<T>;
  clock: Clock;
  engineProbe: EngineProbeFn;
  engine?: Engine;
  hlsProbe?: HlsProbeFn;
  realHlsProbe?: HlsProbeFn;
  acestreamProbe?: AceStreamProbeFn;
  realAcestreamProbe?: AceStreamProbeFn;
  hasActivePlaybackSessions?: () => boolean;
  concurrency?: number;
  timeoutMs?: number;
  maxChannels?: number;
  maxSources?: number;
  realMaxSources?: number;
  realSourceTimeoutMs?: number;
  realTotalTimeoutMs?: number;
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
  requireManifest?: boolean;
  resolver?: SafeFetchResolver;
  transport?: SafeFetchTransport;
} = {}): HlsProbeFn {
  const maxBytes = options.maxBytes ?? DEFAULT_HLS_PROBE_MAX_BYTES;
  const maxRedirects = options.maxRedirects ?? DEFAULT_HLS_PROBE_MAX_REDIRECTS;
  const requireManifest = options.requireManifest ?? false;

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
      if (requireManifest) {
        if (result.status !== 200) {
          return {
            status: "unreachable",
            latencyMs: Math.max(0, Date.now() - startedAt),
            httpStatus: result.status,
            reason: `HTTP ${result.status}.`,
          };
        }
        if (!result.body.toString("utf8").includes("#EXTM3U")) {
          return {
            status: "unreachable",
            latencyMs: Math.max(0, Date.now() - startedAt),
            httpStatus: result.status,
            reason: "El manifiesto HLS no es válido (#EXTM3U ausente).",
          };
        }
      }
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
          if (requireManifest) {
            return {
              status: "unreachable",
              latencyMs,
              httpStatus: error.status ?? null,
              reason: "El manifiesto HLS supera el límite de comprobación.",
            };
          }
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

const INTERNAL_URL_PATTERN = /https?:\/\/|\/ace\/|127\.0\.0\.1|localhost|::1/i;

function sanitizeProbeReason(message: string, fallback: string): string {
  const trimmed = message.trim();
  if (!trimmed || INTERNAL_URL_PATTERN.test(trimmed)) return fallback;
  return trimmed;
}

function isTimeoutError(error: unknown, signal: AbortSignal): boolean {
  if (signal.aborted) return true;
  if (error instanceof HttpError && (error.status === 504 || error.status === 499)) return true;
  if (error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError")) {
    return true;
  }
  return false;
}

export function createRealAceStreamProbe(engine: Engine): AceStreamProbeFn {
  async function stopHandleSafely(handle: PlaybackHandle): Promise<void> {
    try {
      await engine.stop(handle);
    } catch (error) {
      log("warn", "no se pudo parar sesión de comprobación real en el motor", {
        ace: handle.aceId.slice(0, 6),
        message: error instanceof Error ? error.message : "error",
      });
    }
  }

  return async (aceId, { timeoutMs, engineState }): Promise<SourceProbeResult> => {
    const startedAt = Date.now();
    const normalized = normalizeAceId(aceId);
    if (!normalized) {
      return {
        status: "unsupported",
        latencyMs: Math.max(0, Date.now() - startedAt),
        httpStatus: null,
        reason: "Identificador AceStream no válido (40 caracteres hexadecimales).",
      };
    }
    if (!engineState.ok) {
      return {
        status: "unreachable",
        latencyMs: Math.max(0, Date.now() - startedAt),
        httpStatus: null,
        reason: "El motor AceStream no responde.",
      };
    }

    const effectiveTimeoutMs = Math.max(1, timeoutMs);
    const controller = new AbortController();
    let timedOut = false;
    let handle: PlaybackHandle | null = null;
    let timeoutHandle: ReturnType<typeof setTimeout> | null = null;

    const timeoutPromise = new Promise<never>((_, reject) => {
      timeoutHandle = setTimeout(() => {
        timedOut = true;
        controller.abort();
        reject(new HttpError(504, "Tiempo de espera agotado."));
      }, effectiveTimeoutMs);
    });

    try {
      const openPromise = engine.open(normalized);
      void openPromise.then((lateHandle) => {
        if (timedOut) {
          void stopHandleSafely(lateHandle);
        }
      }, () => undefined);

      handle = await Promise.race([openPromise, timeoutPromise]);

      const upstream = await Promise.race([
        engine.fetch(handle.playbackPath, { signal: controller.signal }),
        timeoutPromise,
      ]);

      if (upstream.status !== 200) {
        return {
          status: "unreachable",
          latencyMs: Math.max(0, Date.now() - startedAt),
          httpStatus: upstream.status,
          reason: `HTTP ${upstream.status}.`,
        };
      }

      const text = await Promise.race([upstream.text(), timeoutPromise]);
      if (!text.includes("#EXTM3U")) {
        return {
          status: "unreachable",
          latencyMs: Math.max(0, Date.now() - startedAt),
          httpStatus: upstream.status,
          reason: "El manifiesto HLS no es válido (#EXTM3U ausente).",
        };
      }

      return {
        status: "ok",
        latencyMs: Math.max(0, Date.now() - startedAt),
        httpStatus: upstream.status,
        reason: null,
      };
    } catch (error) {
      const latencyMs = Math.max(0, Date.now() - startedAt);
      if (timedOut || isTimeoutError(error, controller.signal)) {
        return {
          status: "timeout",
          latencyMs,
          httpStatus: null,
          reason: "Tiempo de espera agotado.",
        };
      }
      if (error instanceof HttpError) {
        return {
          status: "unreachable",
          latencyMs,
          httpStatus: error.status,
          reason: sanitizeProbeReason(error.message, "Error al comprobar la fuente AceStream."),
        };
      }
      return {
        status: "unreachable",
        latencyMs,
        httpStatus: null,
        reason: "Error al comprobar la fuente AceStream.",
      };
    } finally {
      if (timeoutHandle !== null) clearTimeout(timeoutHandle);
      if (handle) {
        await stopHandleSafely(handle);
      }
    }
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
  const seenSourceIds = new Set<string>();
  let totalSources = 0;
  for (const ch of selectedChannels) {
    const chSourcesWithIndex: Array<{ source: Source; index: number }> = [];
    for (let i = 0; i < catalog.sources.length; i += 1) {
      const s = catalog.sources[i]!;
      if (s.channelId !== ch.id) continue;
      if (seenSourceIds.has(s.id)) continue;
      seenSourceIds.add(s.id);
      chSourcesWithIndex.push({ source: s, index: i });
    }
    chSourcesWithIndex.sort((a, b) => (a.source.priority !== b.source.priority
      ? a.source.priority - b.source.priority
      : a.index - b.index));
    const chSources = chSourcesWithIndex.map((entry) => entry.source);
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

function isVerifiedRealSource(result: CatalogCheckSourceResult): boolean {
  return result.status === "ok" && result.httpStatus === 200;
}

function stablePartitionSources(
  sources: readonly CatalogCheckSourceResult[],
): CatalogCheckSourceResult[] {
  const passed: CatalogCheckSourceResult[] = [];
  const others: CatalogCheckSourceResult[] = [];
  for (const source of sources) {
    if (isVerifiedRealSource(source)) {
      passed.push(source);
    } else {
      others.push(source);
    }
  }
  return [...passed, ...others];
}

export function createCatalogChecker(options: CatalogCheckerOptions): CatalogChecker {
  const concurrency = options.concurrency ?? DEFAULT_CATALOG_CHECK_CONCURRENCY;
  const timeoutMs = options.timeoutMs ?? DEFAULT_CATALOG_CHECK_TIMEOUT_MS;
  const maxChannels = options.maxChannels ?? MAX_CATALOG_CHECK_CHANNELS;
  const maxSources = options.maxSources ?? MAX_CATALOG_CHECK_SOURCES;
  const realMaxSources = options.realMaxSources ?? MAX_REAL_CATALOG_CHECK_SOURCES;
  const realSourceTimeoutMs = options.realSourceTimeoutMs ?? DEFAULT_REAL_CATALOG_CHECK_SOURCE_TIMEOUT_MS;
  const realTotalTimeoutMs = options.realTotalTimeoutMs ?? DEFAULT_REAL_CATALOG_CHECK_TOTAL_TIMEOUT_MS;
  const hlsProbe = options.hlsProbe ?? createSafeHlsProbe({
    resolver: options.resolver,
    transport: options.transport,
  });
  const realHlsProbe = options.realHlsProbe ?? createSafeHlsProbe({
    requireManifest: true,
    resolver: options.resolver,
    transport: options.transport,
  });
  const acestreamProbe = options.acestreamProbe ?? createDefaultAceStreamProbe();
  const realAcestreamProbe = options.realAcestreamProbe
    ?? (options.engine ? createRealAceStreamProbe(options.engine) : null);

  let running = false;

  return {
    isRunning() {
      return running;
    },

    async check(request: CatalogCheckRequest = {}): Promise<CatalogCheckResponse> {
      const mode: CatalogCheckMode = request.mode ?? "metadata";
      let normalizedChannelIds: string[] | undefined;
      if (request.channelIds !== undefined) {
        const seenChannels = new Set<string>();
        normalizedChannelIds = [];
        for (const id of request.channelIds) {
          const trimmed = id.trim();
          if (!trimmed) {
            throw new HttpError(400, "channelIds no puede contener cadenas vacías.");
          }
          if (seenChannels.has(trimmed)) {
            if (mode === "real") {
              throw new HttpError(400, "channelIds no puede contener duplicados.");
            }
            continue;
          }
          seenChannels.add(trimmed);
          normalizedChannelIds.push(trimmed);
        }
      }

      if (mode === "real") {
        if (options.hasActivePlaybackSessions?.()) {
          throw new HttpError(
            409,
            "No se puede ejecutar la comprobación real mientras haya sesiones de reproducción activas.",
            "catalog_check_playback_active",
          );
        }
        if (!realAcestreamProbe) {
          throw new HttpError(
            503,
            "La comprobación real de AceStream no está disponible.",
            "catalog_check_real_unavailable",
          );
        }
      }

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
      const deadlineWallMs = Date.now() + realTotalTimeoutMs;
      const effectiveMaxSources = mode === "real" ? Math.min(maxSources, realMaxSources) : maxSources;
      const effectiveConcurrency = mode === "real" ? REAL_CATALOG_CHECK_CONCURRENCY : concurrency;

      try {
        const catalog = await options.readCatalog();
        const selection = selectTargets(catalog, normalizedChannelIds, maxChannels, effectiveMaxSources);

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

        const realAceCache = new Map<string, SourceProbeResult>();

        const tasks = flatSources.map((source) => async (): Promise<CatalogCheckSourceResult> => {
          const kind = sourceKindOf(source);
          let sourceTimeoutMs = mode === "real" ? realSourceTimeoutMs : timeoutMs;

          if (mode === "real") {
            const remainingByWall = deadlineWallMs - Date.now();
            const remainingByClock = realTotalTimeoutMs - Math.max(0, options.clock.now() - startedAtMs);
            const remainingTotalMs = Math.min(remainingByWall, remainingByClock);
            if (remainingTotalMs <= 0) {
              return {
                sourceId: source.id,
                channelId: source.channelId,
                kind,
                status: "timeout",
                latencyMs: 0,
                httpStatus: null,
                reason: "Tiempo máximo total de comprobación agotado.",
              };
            }
            sourceTimeoutMs = Math.min(realSourceTimeoutMs, remainingTotalMs);
          }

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
            const activeHlsProbe = mode === "real" ? realHlsProbe : hlsProbe;
            const probe = await activeHlsProbe(url, { timeoutMs: sourceTimeoutMs });
            return {
              sourceId: source.id,
              channelId: source.channelId,
              kind,
              ...probe,
            };
          }

          if (mode === "real") {
            const normalized = normalizeAceId(source.acestreamId);
            if (normalized) {
              const cached = realAceCache.get(normalized);
              if (cached) {
                return {
                  sourceId: source.id,
                  channelId: source.channelId,
                  kind,
                  ...cached,
                };
              }
            }
            const probe = await realAcestreamProbe!(source.acestreamId, {
              timeoutMs: sourceTimeoutMs,
              engineState,
            });
            if (normalized) {
              realAceCache.set(normalized, probe);
            }
            return {
              sourceId: source.id,
              channelId: source.channelId,
              kind,
              ...probe,
            };
          }

          const probe = await acestreamProbe(source.acestreamId, {
            timeoutMs: sourceTimeoutMs,
            engineState,
          });
          return {
            sourceId: source.id,
            channelId: source.channelId,
            kind,
            ...probe,
          };
        });

        const probeResults = await runWithConcurrency(tasks, effectiveConcurrency);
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

        const passedSourceIdsByChannel = new Map<string, Set<string>>();

        const channels: CatalogCheckChannelResult[] = selection.channels.map((ch) => {
          const chSourcesRaw = (selection.sourcesByChannel.get(ch.id) ?? [])
            .map((s) => bySourceId.get(s.id))
            .filter((r): r is CatalogCheckSourceResult => r !== undefined);
          for (const res of chSourcesRaw) {
            counts[res.status] += 1;
          }
          const chSources = mode === "real" ? stablePartitionSources(chSourcesRaw) : chSourcesRaw;
          if (mode === "real") {
            const passedIds = new Set<string>();
            for (const res of chSourcesRaw) {
              if (isVerifiedRealSource(res)) passedIds.add(res.sourceId);
            }
            passedSourceIdsByChannel.set(ch.id, passedIds);
          }
          return {
            channelId: ch.id,
            name: ch.name,
            status: aggregateChannelStatus(chSources),
            sources: chSources,
          };
        });

        let reordered = false;
        let finalSourceIdsByChannel: Map<string, string[]> | null = null;
        if (mode === "real" && options.mutateCatalog) {
          const reorderResult = await options.mutateCatalog((current) => {
            const promoted = promoteVerifiedSources(current, passedSourceIdsByChannel);
            const finalIds = new Map<string, string[]>();
            for (const ch of selection.channels) {
              const entries: Array<{ id: string; priority: number; index: number }> = [];
              for (let i = 0; i < promoted.catalog.sources.length; i += 1) {
                const s = promoted.catalog.sources[i]!;
                if (s.channelId === ch.id) {
                  entries.push({ id: s.id, priority: s.priority, index: i });
                }
              }
              entries.sort((a, b) => (a.priority !== b.priority ? a.priority - b.priority : a.index - b.index));
              finalIds.set(ch.id, entries.map((e) => e.id));
            }
            return {
              catalog: promoted.catalog,
              value: { changed: promoted.changed, finalIds },
            };
          });
          reordered = reorderResult.changed;
          finalSourceIdsByChannel = reorderResult.finalIds;
        }

        const finalChannels: CatalogCheckChannelResult[] = mode === "real" && finalSourceIdsByChannel
          ? channels.map((ch) => {
              const finalIds = finalSourceIdsByChannel.get(ch.channelId);
              if (!finalIds) return ch;
              const byId = new Map(ch.sources.map((s) => [s.sourceId, s]));
              const orderedProbed: CatalogCheckSourceResult[] = [];
              const seen = new Set<string>();
              for (const id of finalIds) {
                const hit = byId.get(id);
                if (hit) {
                  orderedProbed.push(hit);
                  seen.add(id);
                }
              }
              for (const s of ch.sources) {
                if (!seen.has(s.sourceId)) orderedProbed.push(s);
              }
              return {
                ...ch,
                sources: orderedProbed,
                finalSourceIds: finalIds,
              };
            })
          : channels;

        const response: CatalogCheckResponse = {
          mode,
          checkedAt,
          durationMs: Math.max(0, options.clock.now() - startedAtMs),
          channels: finalChannels,
          summary: {
            totalChannels: selection.totalChannels,
            checkedChannels: selection.channels.length,
            skippedChannels: selection.skippedChannels,
            totalSources: selection.totalSources,
            checkedSources: selection.checkedSources,
            skippedSources: selection.skippedSources,
            ...counts,
          },
          ...(mode === "real" ? { reordered } : {}),
        };

        return response;
      } finally {
        running = false;
      }
    },
  };
}
