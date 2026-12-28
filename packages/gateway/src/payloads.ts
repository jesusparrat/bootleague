import {
  parseM3u,
  SPORTS,
  type AddChannelSourceRequest,
  type AgendaEvent,
  type CatalogCheckMode,
  type CatalogCheckRequest,
  type EventInput,
  type ImportEventsRequest,
  type ImportM3uOptions,
  type Quality,
  type ReorderSourcesRequest,
  type ReportSourceHealthRequest,
  type Sport,
  type UpdateChannelRequest,
  type UpdateSourceRequest,
  type UpsertM3uSourceRequest,
} from "@bootleague/domain";
import { normalizeDeviceName, type DevicePatch, type DeviceRole } from "./authStore.ts";
import { HttpError } from "./errors.ts";

export const MAX_M3U_IMPORT_CHANNELS = 500;
export const MAX_EVENTS_IMPORT = 1_000;

const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;

export function parseUpdateChannel(body: Record<string, unknown>): UpdateChannelRequest {
  const patch: UpdateChannelRequest = {};
  if ("name" in body && body.name !== undefined) {
    if (typeof body.name !== "string") throw new HttpError(400, "name tiene que ser texto.");
    patch.name = body.name;
  }
  if ("group" in body && body.group !== undefined) {
    if (body.group !== null && typeof body.group !== "string") {
      throw new HttpError(400, "group tiene que ser texto o null.");
    }
    patch.group = body.group;
  }
  if ("broadcaster" in body && body.broadcaster !== undefined) {
    if (body.broadcaster !== null && typeof body.broadcaster !== "string") {
      throw new HttpError(400, "broadcaster tiene que ser texto o null.");
    }
    patch.broadcaster = body.broadcaster;
  }
  if ("aliases" in body && body.aliases !== undefined) {
    patch.aliases = requireStringArray(body.aliases, "aliases");
  }
  if ("sports" in body && body.sports !== undefined) {
    const items = requireStringArray(body.sports, "sports");
    patch.sports = items as Sport[];
  }
  return patch;
}

export function parseAddSource(body: Record<string, unknown>): AddChannelSourceRequest {
  const aceRaw = typeof body.acestreamId === "string" && body.acestreamId.trim()
    ? body.acestreamId
    : typeof body.aceId === "string"
      ? body.aceId
      : "";
  const input: AddChannelSourceRequest = { acestreamId: aceRaw };
  if ("quality" in body && body.quality !== undefined) {
    if (body.quality !== null && typeof body.quality !== "string") {
      throw new HttpError(400, "quality tiene que ser texto o null.");
    }
    input.quality = body.quality as Quality | "" | null;
  }
  if ("label" in body && body.label !== undefined) {
    if (body.label !== null && typeof body.label !== "string") {
      throw new HttpError(400, "label tiene que ser texto o null.");
    }
    input.label = body.label;
  }
  return input;
}

export function parseUpdateSource(body: Record<string, unknown>): UpdateSourceRequest {
  const patch: UpdateSourceRequest = {};
  if ("label" in body && body.label !== undefined) {
    if (body.label !== null && typeof body.label !== "string") {
      throw new HttpError(400, "label tiene que ser texto o null.");
    }
    patch.label = body.label;
  }
  if ("quality" in body && body.quality !== undefined) {
    if (body.quality !== null && typeof body.quality !== "string") {
      throw new HttpError(400, "quality tiene que ser texto o null.");
    }
    patch.quality = body.quality as Quality | "" | null;
  }
  if ("priority" in body && body.priority !== undefined) {
    if (typeof body.priority !== "number") {
      throw new HttpError(400, "priority tiene que ser un número.");
    }
    patch.priority = body.priority;
  }
  return patch;
}

export function parseReorderSources(body: Record<string, unknown>): ReorderSourcesRequest {
  return { sourceIds: requireStringArray(body.sourceIds, "sourceIds") };
}

export function parseReportHealth(body: Record<string, unknown>): ReportSourceHealthRequest {
  if (typeof body.ok !== "boolean") {
    throw new HttpError(400, "ok tiene que ser booleano.");
  }
  return { ok: body.ok };
}

export function parseDevicePatch(body: Record<string, unknown>): DevicePatch {
  const patch: DevicePatch = {};
  if ("name" in body && body.name !== undefined) {
    const name = normalizeDeviceName(body.name);
    if (!name) {
      throw new HttpError(400, "name tiene que ser texto de 1 a 80 caracteres sin controles.");
    }
    patch.name = name;
  }
  if ("role" in body && body.role !== undefined) {
    if (body.role !== "admin" && body.role !== "lector") {
      throw new HttpError(400, "role tiene que ser lector o admin.");
    }
    patch.role = body.role as DeviceRole;
  }
  if (patch.name === undefined && patch.role === undefined) {
    throw new HttpError(400, "Indica name o role.");
  }
  return patch;
}

export function parseEventInput(value: unknown): EventInput {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new HttpError(400, "El evento tiene que ser un objeto.");
  }
  const body = value as Record<string, unknown>;
  if (typeof body.sport !== "string") throw new HttpError(400, "sport tiene que ser texto.");
  if (typeof body.competition !== "string") throw new HttpError(400, "competition tiene que ser texto.");
  if (typeof body.title !== "string") throw new HttpError(400, "title tiene que ser texto.");
  if (typeof body.startsAt !== "string") throw new HttpError(400, "startsAt tiene que ser texto.");
  if (typeof body.timeKnown !== "boolean") throw new HttpError(400, "timeKnown tiene que ser booleano.");

  const event: EventInput = {
    sport: body.sport as Sport,
    competition: body.competition,
    title: body.title,
    startsAt: body.startsAt,
    timeKnown: body.timeKnown,
  };

  if ("id" in body && body.id !== undefined) {
    if (typeof body.id !== "string") throw new HttpError(400, "id tiene que ser texto.");
    event.id = body.id;
  }
  if ("home" in body && body.home !== undefined) {
    if (body.home !== null && typeof body.home !== "string") {
      throw new HttpError(400, "home tiene que ser texto o null.");
    }
    event.home = body.home;
  }
  if ("away" in body && body.away !== undefined) {
    if (body.away !== null && typeof body.away !== "string") {
      throw new HttpError(400, "away tiene que ser texto o null.");
    }
    event.away = body.away;
  }
  if ("durationEstMin" in body && body.durationEstMin !== undefined) {
    if (body.durationEstMin !== null && typeof body.durationEstMin !== "number") {
      throw new HttpError(400, "durationEstMin tiene que ser número o null.");
    }
    event.durationEstMin = body.durationEstMin;
  }
  if ("broadcasters" in body && body.broadcasters !== undefined) {
    event.broadcasters = requireStringArray(body.broadcasters, "broadcasters");
  }
  if ("source" in body && body.source !== undefined) {
    if (typeof body.source !== "string") throw new HttpError(400, "source tiene que ser texto.");
    event.source = body.source;
  }
  if ("confidence" in body && body.confidence !== undefined) {
    if (typeof body.confidence !== "string") throw new HttpError(400, "confidence tiene que ser texto.");
    event.confidence = body.confidence as "confirmed" | "tentative";
  }
  return event;
}

export function validateM3uImport(text: string, options: ImportM3uOptions = {}): void {
  let parsed;
  try {
    parsed = parseM3u(text, options);
  } catch (error) {
    throw new HttpError(400, error instanceof Error ? error.message : "Lista m3u no válida.");
  }
  if (parsed.entries.length > MAX_M3U_IMPORT_CHANNELS) {
    throw new HttpError(400, `Demasiados canales en la lista m3u (máximo ${MAX_M3U_IMPORT_CHANNELS}).`);
  }
}

export function parseUpsertM3uSource(body: Record<string, unknown>): UpsertM3uSourceRequest {
  if (typeof body.name !== "string") throw new HttpError(400, "name tiene que ser texto.");
  if (typeof body.url !== "string") throw new HttpError(400, "url tiene que ser texto.");
  const req: UpsertM3uSourceRequest = {
    name: body.name,
    url: body.url,
  };
  if ("groups" in body && body.groups !== undefined) {
    req.groups = requireStringArray(body.groups, "groups");
  }
  if ("refreshIntervalMinutes" in body && body.refreshIntervalMinutes !== undefined) {
    if (body.refreshIntervalMinutes !== null && typeof body.refreshIntervalMinutes !== "number") {
      throw new HttpError(400, "refreshIntervalMinutes tiene que ser número o null.");
    }
    req.refreshIntervalMinutes = body.refreshIntervalMinutes;
  }
  return req;
}

export function parseOptionalGroups(value: unknown): string[] | undefined {
  if (value === undefined || value === null) return undefined;
  return requireStringArray(value, "groups");
}

export function parseCatalogCheckRequest(body: Record<string, unknown>): CatalogCheckRequest {
  const req: CatalogCheckRequest = {};

  if ("mode" in body && body.mode !== undefined) {
    if (body.mode !== "metadata" && body.mode !== "real") {
      throw new HttpError(400, "mode tiene que ser metadata o real.");
    }
    req.mode = body.mode as CatalogCheckMode;
  }

  const mode: CatalogCheckMode = req.mode ?? "metadata";

  if ("channelIds" in body && body.channelIds !== undefined) {
    const items = requireStringArray(body.channelIds, "channelIds");
    const seen = new Set<string>();
    const channelIds: string[] = [];
    for (const item of items) {
      const trimmed = item.trim();
      if (!trimmed) {
        throw new HttpError(400, "channelIds no puede contener cadenas vacías.");
      }
      if (seen.has(trimmed)) {
        if (mode === "real") {
          throw new HttpError(400, "channelIds no puede contener duplicados.");
        }
        continue;
      }
      seen.add(trimmed);
      channelIds.push(trimmed);
    }
    req.channelIds = channelIds;
  }

  return req;
}

export function parseImportEvents(body: Record<string, unknown>): ImportEventsRequest {
  if (typeof body.source !== "string") {
    throw new HttpError(400, "source tiene que ser texto.");
  }
  if (!Array.isArray(body.events)) {
    throw new HttpError(400, "events tiene que ser una lista.");
  }
  if (body.events.length > MAX_EVENTS_IMPORT) {
    throw new HttpError(400, `Demasiados eventos en la importación (máximo ${MAX_EVENTS_IMPORT}).`);
  }
  return {
    source: body.source,
    events: body.events.map(parseEventInput),
  };
}

export function filterEvents(events: readonly AgendaEvent[], searchParams: URLSearchParams): AgendaEvent[] {
  const sportRaw = searchParams.get("sport")?.trim() ?? "";
  let sport: Sport | null = null;
  if (sportRaw) {
    if (!(SPORTS as readonly string[]).includes(sportRaw)) {
      throw new HttpError(400, "Deporte no válido.");
    }
    sport = sportRaw as Sport;
  }

  const fromRaw = searchParams.get("from")?.trim() ?? "";
  const toRaw = searchParams.get("to")?.trim() ?? "";
  const fromMs = fromRaw ? parseQueryBound(fromRaw, "from", false) : null;
  const toMs = toRaw ? parseQueryBound(toRaw, "to", true) : null;

  return events
    .filter((event) => {
      if (sport && event.sport !== sport) return false;
      const [startMs, endMs] = eventRangeMs(event);
      if (fromMs !== null && endMs < fromMs) return false;
      if (toMs !== null && startMs > toMs) return false;
      return true;
    })
    .sort((a, b) => {
      const diff = eventRangeMs(a)[0] - eventRangeMs(b)[0];
      if (diff !== 0) return diff;
      return a.id.localeCompare(b.id);
    });
}

const MADRID_DATE_PARTS = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Europe/Madrid",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

function madridOffsetMs(utcMs: number): number {
  const parts = MADRID_DATE_PARTS.formatToParts(new Date(utcMs));
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? 0);
  const asUtc = Date.UTC(
    get("year"),
    get("month") - 1,
    get("day"),
    get("hour"),
    get("minute"),
    get("second"),
  );
  return asUtc - Math.floor(utcMs / 1000) * 1000;
}

function madridStartOfDayMs(dateStr: string): number {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!match) return Number.NaN;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year
    || check.getUTCMonth() !== month - 1
    || check.getUTCDate() !== day
  ) {
    return Number.NaN;
  }
  const naiveUtc = Date.UTC(year, month - 1, day, 0, 0, 0, 0);
  const firstGuess = naiveUtc - madridOffsetMs(naiveUtc);
  return naiveUtc - madridOffsetMs(firstGuess);
}

function nextDateString(dateStr: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!match) return "";
  const next = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + 1));
  return next.toISOString().slice(0, 10);
}

function parseQueryBound(raw: string, label: string, endOfDay: boolean): number {
  let ms: number;
  if (DATE_ONLY_RE.test(raw)) {
    const startMs = madridStartOfDayMs(raw);
    ms = endOfDay ? madridStartOfDayMs(nextDateString(raw)) - 1 : startMs;
  } else {
    ms = Date.parse(raw);
  }
  if (Number.isNaN(ms)) {
    throw new HttpError(400, `Parámetro ${label} no válido.`);
  }
  return ms;
}

function eventRangeMs(event: AgendaEvent): [number, number] {
  if (event.timeKnown) {
    const ms = Date.parse(event.startsAt);
    return [ms, ms];
  }
  if (DATE_ONLY_RE.test(event.startsAt)) {
    const start = madridStartOfDayMs(event.startsAt);
    const end = madridStartOfDayMs(nextDateString(event.startsAt)) - 1;
    return [start, end];
  }
  const start = Date.parse(`${event.startsAt}T00:00:00.000Z`);
  const end = Date.parse(`${event.startsAt}T23:59:59.999Z`);
  return [start, end];
}

function requireStringArray(value: unknown, label: string): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new HttpError(400, `${label} tiene que ser una lista de textos.`);
  }
  return value as string[];
}
