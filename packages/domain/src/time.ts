import { parseIsoTimestampMs } from "./playback.ts";

const CLOCK = new Intl.DateTimeFormat("es-ES", {
  timeZone: "Europe/Madrid",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

const WHEN = new Intl.DateTimeFormat("es-ES", {
  timeZone: "Europe/Madrid",
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

const DAY = new Intl.DateTimeFormat("es-ES", {
  timeZone: "Europe/Madrid",
  day: "numeric",
  month: "short",
});

export type MadridParts = {
  day: string;
  month: string;
  hour: string;
  minute: string;
};

export function madridParts(date: Date): MadridParts {
  const parts = new Intl.DateTimeFormat("es-ES", {
    timeZone: "Europe/Madrid",
    day: "numeric",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return { day: get("day"), month: get("month"), hour: get("hour"), minute: get("minute") };
}

export function formatMadridClock(date: Date): string {
  return CLOCK.format(date);
}

/**
 * Muestra un evento en Europe/Madrid.
 * Sin hora conocida no se imprime 00:00: la fecha, si existe, va con "hora por confirmar".
 */
export function formatMadrid(event: { startsAt: string; timeKnown: boolean }): string {
  if (!event.timeKnown) {
    const day = dateOnly(event.startsAt);
    return day ? `${DAY.format(day)}, hora por confirmar` : "hora por confirmar";
  }
  const date = new Date(event.startsAt);
  if (Number.isNaN(date.getTime())) return "hora por confirmar";
  return `${WHEN.format(date)} (Madrid)`;
}

const MADRID_ISO_DATE_TIME = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Madrid",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

const SERVICE_DAY_LABEL = new Intl.DateTimeFormat("es-ES", {
  timeZone: "UTC",
  weekday: "long",
  day: "numeric",
  month: "short",
});

export const AGENDA_TIME_SLOTS = ["tarde", "noche", "madrugada"] as const;
export type AgendaTimeSlot = (typeof AGENDA_TIME_SLOTS)[number];

export const AGENDA_TIME_SLOT_LABELS: Record<AgendaTimeSlot, string> = {
  tarde: "Tarde",
  noche: "Noche",
  madrugada: "Madrugada",
};

function dateOnly(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day, 12));
  return Number.isNaN(date.getTime()) ? null : date;
}

function shiftCalendarDay(isoDate: string, deltaDays: number): string {
  const date = dateOnly(isoDate);
  if (!date) return isoDate;
  date.setUTCDate(date.getUTCDate() + deltaDays);
  const y = String(date.getUTCFullYear()).padStart(4, "0");
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  const d = String(date.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function previousCalendarDay(isoDate: string): string {
  return shiftCalendarDay(isoDate, -1);
}

function nextCalendarDay(isoDate: string): string {
  return shiftCalendarDay(isoDate, 1);
}

/**
 * Calcula el día de servicio actual en Europe/Madrid (08:00 a 07:59 del día siguiente).
 */
export function currentMadridServiceDay(now: Date | number = Date.now()): string {
  const date = typeof now === "number" ? new Date(now) : now;
  if (Number.isNaN(date.getTime())) return "";
  const parts = MADRID_ISO_DATE_TIME.formatToParts(date);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  const localDate = `${get("year")}-${get("month")}-${get("day")}`;
  const hour = Number(get("hour"));
  return hour < 8 ? previousCalendarDay(localDate) : localDate;
}

export function formatMadridServiceDay(isoDate: string, todayServiceDay?: string | null): string {
  if (isoDate === "sin-fecha") return "Fecha por confirmar";
  const day = dateOnly(isoDate);
  if (!day) return isoDate;
  if (todayServiceDay && dateOnly(todayServiceDay)) {
    if (isoDate === todayServiceDay) return "Hoy";
    if (isoDate === nextCalendarDay(todayServiceDay)) return "Mañana";
    if (isoDate === previousCalendarDay(todayServiceDay)) return "Ayer";
  }
  const formatted = SERVICE_DAY_LABEL.format(day).replace(/\.$/, "");
  return formatted.charAt(0).toUpperCase() + formatted.slice(1);
}

export type MadridServiceDayInfo = {
  serviceDay: string;
  isMadrugada: boolean;
  slot: AgendaTimeSlot | null;
  sortMinutes: number;
  epochMillis: number | null;
};

/**
 * Calcula el día de servicio en Europe/Madrid (08:00 a 07:59 del día siguiente).
 * Nunca resta 8h fijas en UTC para respetar cambios de horario (DST).
 * Los eventos sin hora conocida (timeKnown=false) nunca entran en Madrugada ni en franjas horarias.
 */
export function madridServiceDayInfo(event: { startsAt: string; timeKnown: boolean }): MadridServiceDayInfo {
  if (!event.timeKnown) {
    const match = /^(\d{4}-\d{2}-\d{2})/.exec(event.startsAt.trim());
    return {
      serviceDay: match ? match[1]! : "sin-fecha",
      isMadrugada: false,
      slot: null,
      sortMinutes: -1,
      epochMillis: null,
    };
  }
  const date = new Date(event.startsAt);
  if (Number.isNaN(date.getTime())) {
    return { serviceDay: "sin-fecha", isMadrugada: false, slot: null, sortMinutes: -1, epochMillis: null };
  }
  const parts = MADRID_ISO_DATE_TIME.formatToParts(date);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  const localDate = `${get("year")}-${get("month")}-${get("day")}`;
  const hour = Number(get("hour"));
  const minute = Number(get("minute"));
  const isMadrugada = hour < 8;
  const slot: AgendaTimeSlot = isMadrugada ? "madrugada" : hour >= 20 ? "noche" : "tarde";
  const serviceDay = isMadrugada ? previousCalendarDay(localDate) : localDate;
  const sortMinutes = isMadrugada
    ? (hour + 16) * 60 + minute
    : (hour - 8) * 60 + minute;
  return { serviceDay, isMadrugada, slot, sortMinutes, epochMillis: date.getTime() };
}

export function agendaTimeSlot(event: { startsAt: string; timeKnown: boolean }): AgendaTimeSlot | null {
  return madridServiceDayInfo(event).slot;
}

export type ServiceDayGroup<T extends { startsAt: string; timeKnown: boolean }> = {
  serviceDay: string;
  label: string;
  tarde: T[];
  noche: T[];
  untimed: T[];
  daytime: T[];
  madrugada: T[];
};

type TimedItem<T> = { event: T; epoch: number | null; sort: number };

function compareTimedItems<T>(a: TimedItem<T>, b: TimedItem<T>): number {
  if (a.epoch !== null && b.epoch !== null) return a.epoch - b.epoch;
  return a.sort - b.sort;
}

export function groupEventsByMadridServiceDay<T extends { startsAt: string; timeKnown: boolean }>(
  events: readonly T[],
  now: Date | number = Date.now(),
): ServiceDayGroup<T>[] {
  const todayServiceDay = currentMadridServiceDay(now);
  const buckets = new Map<
    string,
    { untimed: T[]; tarde: TimedItem<T>[]; noche: TimedItem<T>[]; madrugada: TimedItem<T>[] }
  >();
  for (const event of events) {
    const info = madridServiceDayInfo(event);
    let bucket = buckets.get(info.serviceDay);
    if (!bucket) {
      bucket = { untimed: [], tarde: [], noche: [], madrugada: [] };
      buckets.set(info.serviceDay, bucket);
    }
    if (!event.timeKnown || info.slot === null || info.sortMinutes < 0) {
      bucket.untimed.push(event);
    } else {
      bucket[info.slot].push({ event, epoch: info.epochMillis, sort: info.sortMinutes });
    }
  }
  const keys = [...buckets.keys()].sort((a, b) => {
    if (a === "sin-fecha") return 1;
    if (b === "sin-fecha") return -1;
    return a.localeCompare(b);
  });
  return keys.map((serviceDay) => {
    const bucket = buckets.get(serviceDay)!;
    bucket.tarde.sort(compareTimedItems);
    bucket.noche.sort(compareTimedItems);
    bucket.madrugada.sort(compareTimedItems);
    const tarde = bucket.tarde.map((item) => item.event);
    const noche = bucket.noche.map((item) => item.event);
    const madrugada = bucket.madrugada.map((item) => item.event);
    return {
      serviceDay,
      label: formatMadridServiceDay(serviceDay, todayServiceDay || undefined),
      tarde,
      noche,
      untimed: bucket.untimed,
      daytime: [...tarde, ...noche],
      madrugada,
    };
  });
}

/** Ventana de retención tras el inicio del evento antes de considerarlo terminado (150 min). */
export const EVENT_RETENTION_AFTER_START_MS = 150 * 60 * 1000;

export type AgendaEventTemporalStatus = "upcoming" | "live" | "finished" | "unknown";

/**
 * Clasifica el estado temporal de un evento respecto a `now`:
 * - `upcoming` (Próximo): now < startsAt
 * - `live` (En directo): startsAt <= now < startsAt + 150 min
 * - `finished` (Terminado): now >= startsAt + 150 min
 * - `unknown`: timeKnown == false o startsAt no interpretable (sin inventar hora)
 */
export function agendaEventTemporalStatus(
  event: { startsAt: string; timeKnown: boolean },
  now: Date | number = Date.now(),
): AgendaEventTemporalStatus {
  if (!event.timeKnown) return "unknown";
  const startMs = parseIsoTimestampMs(event.startsAt);
  if (startMs === null) return "unknown";
  const nowMs = typeof now === "number" ? now : now.getTime();
  if (!Number.isFinite(nowMs)) return "unknown";
  if (nowMs < startMs) return "upcoming";
  if (nowMs < startMs + EVENT_RETENTION_AFTER_START_MS) return "live";
  return "finished";
}

/**
 * Filtra los eventos visibles de la Agenda de forma independiente al agrupador por día de servicio.
 * Con showFinished == false oculta los eventos terminados (now >= startsAt + 150 min) y conserva
 * siempre los eventos sin hora conocida (timeKnown == false).
 */
export function filterVisibleAgendaEvents<T extends { startsAt: string; timeKnown: boolean }>(
  events: readonly T[],
  now: Date | number = Date.now(),
  showFinished = false,
): T[] {
  if (showFinished) return [...events];
  return events.filter((event) => agendaEventTemporalStatus(event, now) !== "finished");
}
