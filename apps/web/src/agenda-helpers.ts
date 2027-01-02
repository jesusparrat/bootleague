import {
  sourceHealthTier,
  type EventInput,
  type ImportEventsRequest,
  type SourceHealth,
  type SourceHealthTier,
  type Sport,
} from "@bootleague/domain";

export const SPORT_LABELS: Record<Sport, string> = {
  nfl: "NFL",
  football: "Fútbol",
  f1: "Fórmula 1",
  motogp: "MotoGP",
  nba: "NBA",
  tennis: "Tenis",
  other: "Otros",
};

export function sportLabel(sport: Sport): string {
  return SPORT_LABELS[sport] ?? sport;
}

export const HEALTH_TIER_LABELS: Record<SourceHealthTier, string> = {
  reliable: "Fiable",
  untested: "Sin probar",
  flaky: "Dudosa",
  failing: "Alternativa",
};

export function sourceHealthTierLabel(tier: SourceHealthTier): string {
  return HEALTH_TIER_LABELS[tier];
}

/**
 * Formato discreto de salud real basada únicamente en checks y ok observados.
 * Cuando compact es true y aún no hay pruebas, devuelve cadena vacía.
 */
export function formatSourceHealth(health: SourceHealth, compact = false): string {
  if (health.checks <= 0) {
    return compact ? "" : "sin pruebas";
  }
  return `${health.ok}/${health.checks} ok`;
}

export function formatSourceChipLabel(
  source: { quality: string | null; label: string | null; health: SourceHealth },
  index: number,
): string {
  const tier = sourceHealthTier(source);
  const healthText = formatSourceHealth(source.health, true) || null;
  return [
    `Fuente ${index + 1}`,
    sourceHealthTierLabel(tier),
    source.quality,
    source.label,
    healthText,
  ].filter(Boolean).join(" · ");
}

export type SignalSegment = "ok" | "fail" | "unchecked";

/**
 * Calcula 8 segmentos honestos: solo ilumina checks reales (1/1 pinta 1 segmento, no 8/8).
 */
export function signalBarSegments(health: SourceHealth): SignalSegment[] {
  const checks = Math.max(0, Math.floor(health.checks));
  const ok = Math.max(0, Math.min(Math.floor(health.ok), checks));
  const out: SignalSegment[] = [];
  if (checks <= 8) {
    for (let i = 0; i < 8; i += 1) {
      if (i < ok) out.push("ok");
      else if (i < checks) out.push("fail");
      else out.push("unchecked");
    }
    return out;
  }
  const okCount = Math.round((ok / checks) * 8);
  for (let i = 0; i < 8; i += 1) {
    out.push(i < okCount ? "ok" : "fail");
  }
  return out;
}

/**
 * Etiqueta accesible honesta para las 8 barras de señal: describe disponibilidad
 * observada (checks reales), nunca calidad garantizada ni porcentajes inventados.
 */
export function signalBarAriaLabel(health: SourceHealth): string {
  const checks = Math.max(0, Math.floor(health.checks));
  if (checks <= 0) {
    return "Disponibilidad sin pruebas registradas";
  }
  const ok = Math.max(0, Math.min(Math.floor(health.ok), checks));
  return `Disponibilidad observada: ${ok} de ${checks} comprobaciones correctas`;
}

/** Tooltip accesible con contexto breve de las 8 barras de señal. */
export function signalBarTooltip(health: SourceHealth): string {
  const checks = Math.max(0, Math.floor(health.checks));
  if (checks <= 0) {
    return "Sin pruebas registradas aún (cada barra refleja una comprobación real reciente)";
  }
  const ok = Math.max(0, Math.min(Math.floor(health.ok), checks));
  return `Disponibilidad observada: ${ok} de ${checks} comprobaciones correctas (cada barra es una comprobación real)`;
}

/** Formatea un índice 1-based como dial numérico de dos dígitos (01, 02...). */
export function formatDial(index: number): string {
  const value = Math.max(1, Math.floor(index) + 1);
  return String(value).padStart(2, "0");
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_RE = /^(\d{2}):(\d{2})$/;

const madridFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Europe/Madrid",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});

function madridOffsetMs(utcMs: number): number {
  const parts = madridFormatter.formatToParts(new Date(utcMs));
  const map: Record<string, number> = {};
  for (const part of parts) {
    if (part.type !== "literal") map[part.type] = Number(part.value);
  }
  const hour = map.hour === 24 ? 0 : (map.hour ?? 0);
  const asUtc = Date.UTC(
    map.year ?? 1970,
    (map.month ?? 1) - 1,
    map.day ?? 1,
    hour,
    map.minute ?? 0,
    map.second ?? 0,
  );
  return asUtc - utcMs;
}

/**
 * Convierte una fecha (YYYY-MM-DD) y hora (HH:MM) introducidas en horario de Madrid
 * a un instante ISO-8601 en UTC, respetando horario de invierno y verano.
 */
export function madridDateTimeToUtcIso(dateStr: string, timeStr: string): string {
  const dateMatch = DATE_RE.exec(dateStr.trim());
  const timeMatch = TIME_RE.exec(timeStr.trim());
  if (!dateMatch || !timeMatch) {
    throw new Error("La fecha u hora de Madrid no tiene formato válido.");
  }
  const year = Number(dateMatch[1]);
  const month = Number(dateMatch[2]);
  const day = Number(dateMatch[3]);
  const hour = Number(timeMatch[1]);
  const minute = Number(timeMatch[2]);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) {
    throw new Error("La fecha u hora de Madrid está fuera de rango.");
  }
  const wallUtc = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  let guess = wallUtc - madridOffsetMs(wallUtc);
  guess = wallUtc - madridOffsetMs(guess);
  return new Date(guess).toISOString();
}

export function parseCsvList(raw: string): string[] {
  return raw
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

export function parseAgendaImportPayload(rawJson: string, fallbackSource: string): ImportEventsRequest {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    throw new Error("El texto no es un JSON válido.");
  }
  if (Array.isArray(parsed)) {
    const source = fallbackSource.trim();
    if (!source) throw new Error("Indica el nombre de la fuente de la agenda.");
    return { source, events: parsed as EventInput[] };
  }
  if (parsed && typeof parsed === "object") {
    const record = parsed as Record<string, unknown>;
    const source = typeof record.source === "string" && record.source.trim()
      ? record.source.trim()
      : fallbackSource.trim();
    if (!source) throw new Error("Indica el nombre de la fuente de la agenda.");
    if (!Array.isArray(record.events)) {
      throw new Error("El JSON debe ser una lista de eventos o un objeto con la propiedad events.");
    }
    return { source, events: record.events as EventInput[] };
  }
  throw new Error("El JSON debe ser una lista de eventos o un objeto con la propiedad events.");
}
