import { channelKey, normalize } from "./text.ts";
import type { AgendaEvent, Channel, Source } from "./types.ts";

export type SourceHealthTier = "reliable" | "untested" | "flaky" | "failing";

const TIER_RANK: Record<SourceHealthTier, number> = {
  reliable: 0,
  untested: 1,
  flaky: 2,
  failing: 3,
};

/**
 * Clasifica el historial de salud de una fuente en uno de cuatro niveles:
 * fiable (>=50 % ok), sin probar (0 checks), dudosa (<50 % ok) o suele fallar (0 ok).
 */
export function sourceHealthTier(source: Pick<Source, "health">): SourceHealthTier {
  const { ok, checks } = source.health;
  if (checks <= 0) return "untested";
  if (ok <= 0) return "failing";
  return ok / checks >= 0.5 ? "reliable" : "flaky";
}

/**
 * Ordena las fuentes de un canal para reproducción y failover en 5 niveles deterministas:
 * 0 fiable, 1 sin probar, 2 dudosa, 3 suele fallar y 4 fallida en la sesión actual.
 */
export function sortSourcesForPlayback(
  sources: readonly Source[],
  failedIds?: Iterable<string>,
): Source[] {
  const failed = failedIds ? new Set(failedIds) : null;
  return [...sources].sort((a, b) => {
    const rankA = sourceRank(a, failed);
    const rankB = sourceRank(b, failed);
    if (rankA !== rankB) return rankA - rankB;

    if (rankA === 0 || rankA === 2) {
      const lastDiff = compareLastOkAtDesc(a.health.lastOkAt, b.health.lastOkAt);
      if (lastDiff !== 0) return lastDiff;
      const ratioDiff = healthRatio(b) - healthRatio(a);
      if (ratioDiff !== 0) return ratioDiff;
    } else if (rankA === 3) {
      const checksDiff = a.health.checks - b.health.checks;
      if (checksDiff !== 0) return checksDiff;
    }

    if (a.priority !== b.priority) return a.priority - b.priority;
    return a.id.localeCompare(b.id);
  });
}

function sourceRank(source: Source, failed: Set<string> | null): number {
  if (failed?.has(source.id)) return 4;
  return TIER_RANK[sourceHealthTier(source)];
}

function healthRatio(source: Source): number {
  return source.health.checks > 0 ? source.health.ok / source.health.checks : 0;
}

function compareLastOkAtDesc(a: string | null, b: string | null): number {
  const aTime = parseTimestamp(a);
  const bTime = parseTimestamp(b);
  if (aTime === bTime) return 0;
  if (aTime === null) return 1;
  if (bTime === null) return -1;
  return bTime - aTime;
}

function parseTimestamp(value: string | null): number | null {
  if (!value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Empareja canales del usuario con un evento de la agenda sin acentos,
 * priorizando coincidencias con broadcasters y usando sports como refuerzo o respaldo.
 */
export function matchChannelsForEvent(
  event: Pick<AgendaEvent, "broadcasters" | "sport">,
  channels: readonly Channel[],
): Channel[] {
  const broadcasters = uniqueNormalized(event.broadcasters);
  const scored: { channel: Channel; broadcasterScore: number; sportMatch: boolean; sortKey: string }[] = [];

  for (const channel of channels) {
    const broadcasterScore = scoreBroadcaster(channel, broadcasters);
    const sportMatch = channel.sports.includes(event.sport);
    if (broadcasterScore === 0 && !sportMatch) continue;
    scored.push({
      channel,
      broadcasterScore,
      sportMatch,
      sortKey: normalize(channel.name),
    });
  }

  const hasBroadcasterMatch = scored.some((item) => item.broadcasterScore > 0);
  const filtered = hasBroadcasterMatch
    ? scored.filter((item) => item.broadcasterScore > 0)
    : scored;

  filtered.sort((a, b) => {
    if (a.broadcasterScore !== b.broadcasterScore) return b.broadcasterScore - a.broadcasterScore;
    if (a.sportMatch !== b.sportMatch) return a.sportMatch ? -1 : 1;
    const nameDiff = a.sortKey.localeCompare(b.sortKey);
    if (nameDiff !== 0) return nameDiff;
    return a.channel.id.localeCompare(b.channel.id);
  });

  return filtered.map((item) => item.channel);
}

function scoreBroadcaster(channel: Channel, broadcasters: string[]): number {
  if (broadcasters.length === 0) return 0;
  const candidates = uniqueNormalized([
    channel.broadcaster ?? "",
    channel.name,
    channelKey(channel.name),
    ...channel.aliases,
  ]);
  let best = 0;
  for (const target of broadcasters) {
    for (const candidate of candidates) {
      if (candidate === target) return 4;
      if (target.length >= 2 && candidate.length >= 2) {
        if (candidate.includes(target) || target.includes(candidate)) {
          if (best < 2) best = 2;
        }
      }
    }
  }
  return best;
}

function uniqueNormalized(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    const clean = normalize(value);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}
