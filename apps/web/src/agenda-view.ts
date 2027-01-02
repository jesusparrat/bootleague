import {
  currentMadridServiceDay,
  filterVisibleAgendaEvents,
  madridServiceDayInfo,
  matchChannelsForEvent,
  type AgendaEvent,
  type Channel,
  type Sport,
} from "@bootleague/domain";

export type AgendaDayFilter = "today" | "tomorrow" | "all";

export type AgendaSportGroup =
  | ""
  | "football"
  | "basketball"
  | "motor"
  | "tennis"
  | "nfl"
  | "other";

export type AgendaSportGroupId = Exclude<AgendaSportGroup, "">;

export const AGENDA_DAY_OPTIONS: readonly { id: AgendaDayFilter; label: string }[] = [
  { id: "today", label: "Hoy" },
  { id: "tomorrow", label: "Mañana" },
];

export const AGENDA_SPORT_GROUP_OPTIONS: readonly { id: AgendaSportGroup; label: string }[] = [
  { id: "", label: "Todos" },
  { id: "football", label: "Fútbol" },
  { id: "basketball", label: "Baloncesto" },
  { id: "motor", label: "Motor" },
  { id: "tennis", label: "Tenis" },
  { id: "nfl", label: "NFL" },
  { id: "other", label: "Otros" },
];

export const AGENDA_SPORT_GROUP_LABELS: Record<AgendaSportGroupId, string> = {
  football: "Fútbol",
  basketball: "Baloncesto",
  motor: "Motor",
  tennis: "Tenis",
  nfl: "NFL",
  other: "Otros",
};

const ISO_DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ROUND_SUFFIX_RE = /\s*(?:·|-)\s*j(?:ornada)?\s*\d+\s*$/i;

const madridClockFormatter = new Intl.DateTimeFormat("es-ES", {
  timeZone: "Europe/Madrid",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

function foldText(raw: string): string {
  return raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function stripRoundSuffix(raw: string): string {
  return raw.trim().replace(/\s+/g, " ").replace(ROUND_SUFFIX_RE, "").trim();
}

export function isValidIsoCalendarDay(raw: string): boolean {
  const match = ISO_DAY_RE.exec(raw.trim());
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const dt = new Date(Date.UTC(year, month - 1, day));
  return dt.getUTCFullYear() === year
    && dt.getUTCMonth() === month - 1
    && dt.getUTCDate() === day;
}

/**
 * Suma o resta días de calendario sobre una clave YYYY-MM-DD usando UTC puro,
 * independiente del huso horario del navegador y de cambios de horario.
 */
export function shiftIsoCalendarDay(dayKey: string, deltaDays: number): string {
  const match = ISO_DAY_RE.exec(dayKey.trim());
  if (!match) return dayKey;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const shifted = new Date(Date.UTC(year, month - 1, day + deltaDays));
  const y = String(shifted.getUTCFullYear()).padStart(4, "0");
  const m = String(shifted.getUTCMonth() + 1).padStart(2, "0");
  const d = String(shifted.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export type CanonicalCompetition = {
  key: string;
  label: string;
};

const CANONICAL_COMPETITIONS: readonly { key: string; label: string; aliases: readonly string[] }[] = [
  { key: "laliga", label: "LaLiga", aliases: ["laliga", "la liga", "laliga ea sports", "primera division"] },
  {
    key: "laliga-hypermotion",
    label: "LaLiga Hypermotion",
    aliases: ["laliga hypermotion", "la liga hypermotion", "segunda division"],
  },
  {
    key: "champions-league",
    label: "Champions League",
    aliases: ["champions", "champions league", "uefa champions league", "liga de campeones"],
  },
  { key: "europa-league", label: "Europa League", aliases: ["europa league", "uefa europa league"] },
  { key: "conference-league", label: "Conference League", aliases: ["conference league", "uefa conference league"] },
  { key: "premier-league", label: "Premier League", aliases: ["premier", "premier league"] },
  { key: "serie-a", label: "Serie A", aliases: ["serie a"] },
  { key: "bundesliga", label: "Bundesliga", aliases: ["bundesliga"] },
  { key: "ligue-1", label: "Ligue 1", aliases: ["ligue 1"] },
  { key: "copa-del-rey", label: "Copa del Rey", aliases: ["copa del rey"] },
  { key: "nba", label: "NBA", aliases: ["nba"] },
  { key: "wnba", label: "WNBA", aliases: ["wnba"] },
  {
    key: "euroliga",
    label: "Euroliga",
    aliases: ["euroliga", "euroleague", "turkish airlines euroleague"],
  },
  {
    key: "liga-endesa",
    label: "Liga Endesa",
    aliases: ["acb", "liga acb", "liga endesa", "liga endesa acb", "endesa"],
  },
  { key: "eurocup", label: "EuroCup", aliases: ["eurocup", "bkt eurocup"] },
  { key: "f1", label: "Fórmula 1", aliases: ["f1", "formula 1", "formula1"] },
  { key: "motogp", label: "MotoGP", aliases: ["motogp", "moto gp"] },
  { key: "nfl", label: "NFL", aliases: ["nfl"] },
];

const COMPETITION_ALIAS_MAP = new Map<string, CanonicalCompetition>();
for (const item of CANONICAL_COMPETITIONS) {
  for (const alias of item.aliases) {
    COMPETITION_ALIAS_MAP.set(alias, { key: item.key, label: item.label });
  }
}

export function normalizeCompetitionKey(raw: string): string {
  return canonicalCompetitionDisplay(raw).key;
}

export function canonicalCompetitionDisplay(raw: string): CanonicalCompetition {
  const cleaned = stripRoundSuffix(raw);
  const folded = foldText(cleaned);
  if (!folded) return { key: "", label: "" };
  const exact = COMPETITION_ALIAS_MAP.get(folded);
  if (exact) return exact;
  return {
    key: folded.replace(/\s+/g, "-"),
    label: cleaned,
  };
}

const BASKETBALL_COMP_RE = /\b(?:nba|wnba|euroliga|euroleague|eurocup|acb|endesa|baloncesto|basketball|fiba)\b/;
const MOTOR_COMP_RE = /\b(?:f1|formula\s*1|formula1|motogp|moto\s*gp|moto2|moto3|rally|wrc|indycar|nascar|superbikes|wsbk|dakar|le\s*mans)\b/;
const FOOTBALL_COMP_RE = /\b(?:laliga|la\s*liga|hypermotion|champions|europa\s*league|conference\s*league|premier\s*league|serie\s*a|bundesliga|ligue\s*1|copa\s*del\s*rey|supercopa|saudi\s*pro|primera\s*federacion|futbol|football|soccer)\b/;
const TENNIS_COMP_RE = /\b(?:atp|wta|wimbledon|roland\s*garros|us\s*open|australian\s*open|copa\s*davis|davis\s*cup|billie\s*jean|tenis|tennis)\b/;
const NFL_COMP_RE = /\b(?:nfl|super\s*bowl)\b/;

export function classifyAgendaSportGroup(
  event: Pick<AgendaEvent, "sport" | "competition">,
): AgendaSportGroupId {
  const comp = foldText(stripRoundSuffix(event.competition));
  if (event.sport === "nba" || BASKETBALL_COMP_RE.test(comp)) return "basketball";
  if (event.sport === "f1" || event.sport === "motogp" || MOTOR_COMP_RE.test(comp)) return "motor";
  if (event.sport === "football" || FOOTBALL_COMP_RE.test(comp)) return "football";
  if (event.sport === "tennis" || TENNIS_COMP_RE.test(comp)) return "tennis";
  if (event.sport === "nfl" || NFL_COMP_RE.test(comp)) return "nfl";
  return "other";
}

export function mapLegacySportToAgendaFilter(legacySport: Sport): {
  sportGroup: AgendaSportGroupId;
  competition: string;
} {
  switch (legacySport) {
    case "football":
      return { sportGroup: "football", competition: "" };
    case "nba":
      return { sportGroup: "basketball", competition: "nba" };
    case "f1":
      return { sportGroup: "motor", competition: "f1" };
    case "motogp":
      return { sportGroup: "motor", competition: "motogp" };
    case "tennis":
      return { sportGroup: "tennis", competition: "" };
    case "nfl":
      return { sportGroup: "nfl", competition: "" };
    default:
      return { sportGroup: "other", competition: "" };
  }
}

export type CompetitionOption = {
  key: string;
  label: string;
  count: number;
};

/**
 * Extrae las sub-píldoras de competición a partir de event.competition (nunca del título)
 * para los eventos filtrados por el grupo deportivo actual.
 */
export function extractCompetitionOptions(
  events: readonly AgendaEvent[],
  sportGroup: AgendaSportGroup,
): CompetitionOption[] {
  const counts = new Map<string, CompetitionOption>();
  for (const event of events) {
    if (sportGroup && classifyAgendaSportGroup(event) !== sportGroup) continue;
    const comp = canonicalCompetitionDisplay(event.competition);
    if (!comp.key) continue;
    const existing = counts.get(comp.key);
    if (existing) {
      existing.count += 1;
    } else {
      counts.set(comp.key, { key: comp.key, label: comp.label, count: 1 });
    }
  }
  return [...counts.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, "es"));
}

export type AgendaViewFilters = {
  day: AgendaDayFilter;
  sportGroup: AgendaSportGroup;
  competition: string;
  from: string;
  to: string;
  showFinished: boolean;
  query?: string;
  channelId?: string | null;
};

function matchesDayAndDateRange(
  event: AgendaEvent,
  filters: Pick<AgendaViewFilters, "day" | "from" | "to">,
  todayServiceDay: string,
  tomorrowServiceDay: string,
): boolean {
  const info = madridServiceDayInfo(event);
  const serviceDay = info.serviceDay;

  if (filters.day === "today" && serviceDay !== todayServiceDay) {
    return false;
  }
  if (filters.day === "tomorrow" && serviceDay !== tomorrowServiceDay) {
    return false;
  }

  const from = isValidIsoCalendarDay(filters.from) ? filters.from.trim() : "";
  const to = isValidIsoCalendarDay(filters.to) ? filters.to.trim() : "";
  if (from || to) {
    if (!serviceDay) return false;
    if (from && serviceDay < from) return false;
    if (to && serviceDay > to) return false;
  }
  return true;
}

export function filterAgendaEventsForDayAndDates(
  events: readonly AgendaEvent[],
  filters: Pick<AgendaViewFilters, "day" | "from" | "to" | "showFinished">,
  nowMs: number,
): AgendaEvent[] {
  const visible = filterVisibleAgendaEvents(events, nowMs, filters.showFinished);
  const todayServiceDay = currentMadridServiceDay(nowMs);
  const tomorrowServiceDay = shiftIsoCalendarDay(todayServiceDay, 1);
  return visible.filter((event) =>
    matchesDayAndDateRange(event, filters, todayServiceDay, tomorrowServiceDay),
  );
}

export function matchesAgendaSearch(
  event: AgendaEvent,
  query: string,
  channels: readonly Channel[] = [],
): boolean {
  const foldedQuery = foldText(query);
  if (!foldedQuery) return true;
  const tokens = foldedQuery.split(" ").filter(Boolean);
  if (tokens.length === 0) return true;

  const matchedChannels = channels.length > 0 ? matchChannelsForEvent(event, channels) : [];
  const parts: string[] = [
    event.title,
    event.competition,
    canonicalCompetitionDisplay(event.competition).label,
    ...event.broadcasters,
  ];
  for (const ch of matchedChannels) {
    parts.push(ch.name);
    if (ch.broadcaster) parts.push(ch.broadcaster);
    if (ch.aliases) parts.push(...ch.aliases);
  }
  const haystack = foldText(parts.join(" "));
  return tokens.every((token) => haystack.includes(token));
}

export function countTodayEventsByChannel(
  events: readonly AgendaEvent[],
  channels: readonly Channel[],
  nowMs: number = Date.now(),
): Map<string, number> {
  const counts = new Map<string, number>();
  if (events.length === 0 || channels.length === 0) return counts;
  const todayEvents = filterAgendaEventsForDayAndDates(
    events,
    { day: "today", from: "", to: "", showFinished: false },
    nowMs,
  );
  for (const event of todayEvents) {
    const matched = matchChannelsForEvent(event, channels);
    for (const ch of matched) {
      counts.set(ch.id, (counts.get(ch.id) ?? 0) + 1);
    }
  }
  return counts;
}

export function filterAgendaEventsForView(
  events: readonly AgendaEvent[],
  filters: AgendaViewFilters,
  nowMs: number,
  channels: readonly Channel[] = [],
): AgendaEvent[] {
  const scoped = filterAgendaEventsForDayAndDates(events, filters, nowMs);
  const query = (filters.query ?? "").trim();
  const channelId = filters.channelId ?? null;
  return scoped.filter((event) => {
    if (filters.sportGroup && classifyAgendaSportGroup(event) !== filters.sportGroup) {
      return false;
    }
    if (filters.competition) {
      const compKey = normalizeCompetitionKey(event.competition);
      if (compKey !== filters.competition) return false;
    }
    if (channelId) {
      const matched = matchChannelsForEvent(event, channels);
      if (!matched.some((ch) => ch.id === channelId)) return false;
    } else if (query) {
      if (!matchesAgendaSearch(event, query, channels)) return false;
    }
    return true;
  });
}

/**
 * Formatea la hora humana en Europe/Madrid (p. ej. "20:30") sin fecha ni "(Madrid)".
 * Los eventos sin hora conocida devuelven "Hora por confirmar".
 */
export function formatHumanAgendaTime(event: Pick<AgendaEvent, "startsAt" | "timeKnown">): string {
  if (!event.timeKnown) return "Hora por confirmar";
  const parsed = Date.parse(event.startsAt);
  if (Number.isNaN(parsed)) return "Hora por confirmar";
  const formatted = madridClockFormatter.format(new Date(parsed));
  return formatted.startsWith("24:") ? `00:${formatted.slice(3)}` : formatted;
}

const COMPACT_CHANNEL_RULES: readonly [RegExp, string][] = [
  [/\bLiga\s+De\s+Campeones\b/gi, "Camp."],
  [/\bBaloncesto\b/gi, "Bal."],
  [/\bDeportes\b/gi, "Dep."],
  [/\bLaLiga\s*TV\s+Hypermotion\b/gi, "Hyper."],
  [/\bLaLiga\s+Hypermotion\b/gi, "Hyper."],
  [/\bLaLigaTV\b/gi, "LaLiga"],
  [/\bTennis\s+Channel\b/gi, "Tennis Ch."],
  [/\bSky\s+Sports?\s+/gi, "Sky "],
];

/**
 * Etiqueta compacta para el chip de canal en Agenda móvil (<= 640 px),
 * preservando siempre el número final de canal (p. ej. "DAZN Baloncesto 2" -> "DAZN Bal. 2").
 */
export function formatCompactChannelLabel(rawName: string): string {
  const trimmed = rawName.trim().replace(/\s+/g, " ");
  if (trimmed.length <= 13) return trimmed;
  let compact = trimmed;
  for (const [pattern, replacement] of COMPACT_CHANNEL_RULES) {
    compact = compact.replace(pattern, replacement);
  }
  compact = compact.replace(/\s+/g, " ").trim();
  if (compact.length <= 14) return compact;
  const suffixMatch = /^(.*?)(\s+(?:\d+|4K))$/i.exec(compact);
  if (suffixMatch) {
    const base = suffixMatch[1]!.trim();
    const suffix = suffixMatch[2]!;
    const maxBase = Math.max(4, 14 - suffix.length - 1);
    if (base.length > maxBase) {
      return `${base.slice(0, maxBase).trimEnd()}…${suffix}`;
    }
  }
  return compact;
}
