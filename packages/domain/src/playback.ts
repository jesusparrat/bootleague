import { channelKey, normalize } from "./text.ts";
import type { AgendaEvent, Channel, Source } from "./types.ts";

export type SourceHealthTier = "reliable" | "untested" | "flaky" | "failing";

/**
 * Especificación común de rangos de ordenación de fuentes (paridad 1:1 con Android TV SourceOrdering.kt):
 * 0 fiable, 1 sin probar, 2 dudosa, 3 suele fallar y 4 fallida en la sesión actual.
 */
export const TIER_RANK: Readonly<Record<SourceHealthTier, number>> = Object.freeze({
  reliable: 0,
  untested: 1,
  flaky: 2,
  failing: 3,
});

export const FAILED_IN_SESSION_RANK = 4;

const ISO_INSTANT_RE =
  /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(?:([Zz])|([+-])(\d{2}):(\d{2}))$/;

/**
 * Analiza un instante ISO-8601 estricto con desplazamiento UTC (Z o +/-HH:MM) a milisegundos epoch.
 * Devuelve null para nulos, cadenas vacías, fechas sin hora/zona o fechas imposibles (como 30 de febrero).
 * Comportamiento 1:1 con SourceOrdering.parseIsoTimestampMs en Android TV.
 */
export function parseIsoTimestampMs(value: string | null | undefined): number | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  const match = ISO_INSTANT_RE.exec(trimmed);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
    return null;
  }
  const fracRaw = match[7] ?? "";
  const millis = fracRaw ? Number(fracRaw.slice(0, 3).padEnd(3, "0")) : 0;
  let offsetMinutes = 0;
  if (!match[8]) {
    const sign = match[9] === "-" ? -1 : 1;
    const offH = Number(match[10]);
    const offM = Number(match[11]);
    if (offH > 18 || offM > 59 || (offH === 18 && offM > 0)) return null;
    offsetMinutes = sign * (offH * 60 + offM);
  }
  const utcCheck = new Date(Date.UTC(year, month - 1, day, hour, minute, second, millis));
  if (
    utcCheck.getUTCFullYear() !== year
    || utcCheck.getUTCMonth() !== month - 1
    || utcCheck.getUTCDate() !== day
  ) {
    return null;
  }
  return utcCheck.getTime() - offsetMinutes * 60_000;
}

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
 * Desempates:
 * - En fiable (0) y dudosa (2): lastOkAt desc (nulos e inválidos al final), ratio ok/checks desc.
 * - En suele fallar (3): checks asc (menos fallos registrados primero).
 * - En todos los niveles: priority asc e id lexicográfico asc.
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
    return compareLexicographic(a.id, b.id);
  });
}

function sourceRank(source: Source, failed: Set<string> | null): number {
  if (failed?.has(source.id)) return FAILED_IN_SESSION_RANK;
  return TIER_RANK[sourceHealthTier(source)];
}

function healthRatio(source: Source): number {
  return source.health.checks > 0 ? source.health.ok / source.health.checks : 0;
}

function compareLastOkAtDesc(a: string | null, b: string | null): number {
  const aTime = parseIsoTimestampMs(a);
  const bTime = parseIsoTimestampMs(b);
  if (aTime === bTime) return 0;
  if (aTime === null) return 1;
  if (bTime === null) return -1;
  return aTime > bTime ? -1 : 1;
}

function compareLexicographic(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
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
  for (const target of broadcasters) {
    for (const candidate of candidates) {
      if (candidate === target) return 4;
    }
  }
  return 0;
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

const ES_NAME_COLLATOR = new Intl.Collator("es-ES", { sensitivity: "base" });

export type DisplayChannel = Pick<Channel, "id" | "name" | "order">;

function validChannelOrder(order: number | undefined): number | null {
  return typeof order === "number" && Number.isFinite(order) ? order : null;
}

/**
 * Comparador determinista de canales para visualización (paridad 1:1 con ChannelOrdering.kt):
 * 1. Favoritos primero.
 * 2. `order` explícito ascendente (si existe).
 * 3. Posición original en el catálogo.
 * 4. Desempate final por nombre con collator `es-ES`.
 */
export function compareChannelsForDisplay(
  a: DisplayChannel,
  b: DisplayChannel,
  favorites: ReadonlySet<string>,
  indexA?: number,
  indexB?: number,
): number {
  const favA = favorites.has(a.id);
  const favB = favorites.has(b.id);
  if (favA !== favB) return favA ? -1 : 1;

  const orderA = validChannelOrder(a.order);
  const orderB = validChannelOrder(b.order);
  if (orderA !== null && orderB !== null) {
    if (orderA !== orderB) return orderA - orderB;
  } else if (orderA !== null) {
    return -1;
  } else if (orderB !== null) {
    return 1;
  }

  if (indexA !== undefined && indexB !== undefined && indexA !== indexB) {
    return indexA - indexB;
  }

  return ES_NAME_COLLATOR.compare(a.name, b.name);
}

/**
 * Ordena canales para mostrar en la lista respetando favoritos locales, `order` explícito,
 * posición original en el catálogo y desempate final por nombre (`es-ES`).
 * Ignora silenciosamente identificadores favoritos que ya no existen en el catálogo.
 */
export function sortChannelsForDisplay<T extends DisplayChannel>(
  channels: readonly T[],
  favoriteIds?: Iterable<string>,
): T[] {
  const favorites = favoriteIds ? new Set(favoriteIds) : new Set<string>();
  return channels
    .map((channel, index) => ({ channel, index }))
    .sort((a, b) => compareChannelsForDisplay(a.channel, b.channel, favorites, a.index, b.index))
    .map((entry) => entry.channel);
}
