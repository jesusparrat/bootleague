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
  month: "long",
});

function dateOnly(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day, 12));
  return Number.isNaN(date.getTime()) ? null : date;
}

function previousCalendarDay(isoDate: string): string {
  const date = dateOnly(isoDate);
  if (!date) return isoDate;
  date.setUTCDate(date.getUTCDate() - 1);
  const y = String(date.getUTCFullYear()).padStart(4, "0");
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  const d = String(date.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function formatMadridServiceDay(isoDate: string): string {
  const day = dateOnly(isoDate);
  if (!day) return isoDate;
  const formatted = SERVICE_DAY_LABEL.format(day);
  return formatted.charAt(0).toUpperCase() + formatted.slice(1);
}

export type MadridServiceDayInfo = {
  serviceDay: string;
  isMadrugada: boolean;
  sortMinutes: number;
};

/**
 * Calcula el día de servicio en Europe/Madrid (08:00 a 07:59 del día siguiente).
 * Nunca resta 8h fijas en UTC para respetar cambios de horario (DST).
 * Los eventos sin hora conocida (timeKnown=false) nunca entran en Madrugada.
 */
export function madridServiceDayInfo(event: { startsAt: string; timeKnown: boolean }): MadridServiceDayInfo {
  if (!event.timeKnown) {
    const match = /^(\d{4}-\d{2}-\d{2})/.exec(event.startsAt.trim());
    return {
      serviceDay: match ? match[1]! : "sin-fecha",
      isMadrugada: false,
      sortMinutes: -1,
    };
  }
  const date = new Date(event.startsAt);
  if (Number.isNaN(date.getTime())) {
    return { serviceDay: "sin-fecha", isMadrugada: false, sortMinutes: -1 };
  }
  const parts = MADRID_ISO_DATE_TIME.formatToParts(date);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  const localDate = `${get("year")}-${get("month")}-${get("day")}`;
  const hour = Number(get("hour"));
  const minute = Number(get("minute"));
  const isMadrugada = hour < 8;
  const serviceDay = isMadrugada ? previousCalendarDay(localDate) : localDate;
  const sortMinutes = isMadrugada
    ? (hour + 16) * 60 + minute
    : (hour - 8) * 60 + minute;
  return { serviceDay, isMadrugada, sortMinutes };
}

export type ServiceDayGroup<T extends { startsAt: string; timeKnown: boolean }> = {
  serviceDay: string;
  label: string;
  untimed: T[];
  daytime: T[];
  madrugada: T[];
};

export function groupEventsByMadridServiceDay<T extends { startsAt: string; timeKnown: boolean }>(
  events: readonly T[],
): ServiceDayGroup<T>[] {
  const buckets = new Map<
    string,
    { untimed: T[]; daytime: { event: T; sort: number }[]; madrugada: { event: T; sort: number }[] }
  >();
  for (const event of events) {
    const info = madridServiceDayInfo(event);
    let bucket = buckets.get(info.serviceDay);
    if (!bucket) {
      bucket = { untimed: [], daytime: [], madrugada: [] };
      buckets.set(info.serviceDay, bucket);
    }
    if (!event.timeKnown || info.sortMinutes < 0) {
      bucket.untimed.push(event);
    } else if (info.isMadrugada) {
      bucket.madrugada.push({ event, sort: info.sortMinutes });
    } else {
      bucket.daytime.push({ event, sort: info.sortMinutes });
    }
  }
  const keys = [...buckets.keys()].sort((a, b) => {
    if (a === "sin-fecha") return 1;
    if (b === "sin-fecha") return -1;
    return a.localeCompare(b);
  });
  return keys.map((serviceDay) => {
    const bucket = buckets.get(serviceDay)!;
    bucket.daytime.sort((a, b) => a.sort - b.sort);
    bucket.madrugada.sort((a, b) => a.sort - b.sort);
    return {
      serviceDay,
      label: serviceDay === "sin-fecha" ? "Fecha por confirmar" : formatMadridServiceDay(serviceDay),
      untimed: bucket.untimed,
      daytime: bucket.daytime.map((item) => item.event),
      madrugada: bucket.madrugada.map((item) => item.event),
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
