import { channelKey, normalize } from "./text.ts";
import type { AgendaEvent, Channel, Source } from "./types.ts";

/**
 * Ordena las fuentes de un canal para reproducción y failover.
 * Mantiene priority ascendente, relegando fuentes con historial de solo fallos
 * y dejando al final las fuentes ya fallidas en la sesión actual.
 */
export function sortSourcesForPlayback(
  sources: readonly Source[],
  failedIds?: Iterable<string>,
): Source[] {
  const failed = failedIds ? new Set(failedIds) : null;
  return [...sources].sort((a, b) => {
    const rankDiff = sourceRank(a, failed) - sourceRank(b, failed);
    if (rankDiff !== 0) return rankDiff;
    if (a.priority !== b.priority) return a.priority - b.priority;
    return a.id.localeCompare(b.id);
  });
}

function sourceRank(source: Source, failed: Set<string> | null): number {
  if (failed?.has(source.id)) return 2;
  if (source.health.checks > 0 && source.health.ok === 0) return 1;
  return 0;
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
