import type {
  AddChannelSourceRequest,
  EventInput,
  UpdateChannelRequest,
  UpdateSourceRequest,
} from "./api.ts";
import { CatalogError, isValidCalendarDate } from "./catalog.ts";
import { suggestGroup } from "./group.ts";
import { normalizeAceId } from "./ids.ts";
import { parseM3u } from "./m3u.ts";
import { parseIsoTimestampMs } from "./playback.ts";
import { channelKey } from "./text.ts";
import {
  QUALITIES,
  SPORTS,
  type AgendaEvent,
  type Catalog,
  type Channel,
  type Quality,
  type Source,
  type Sport,
} from "./types.ts";

const UUID_RE = /^[0-9a-f-]{36}$/i;

export type ChannelInput = {
  name: string;
  group?: string | null;
  broadcaster?: string | null;
  aliases?: string[];
  acestreamId: string;
  quality?: string | null;
  label?: string | null;
};

export function addChannel(catalog: Catalog, input: ChannelInput): {
  catalog: Catalog;
  channel: Channel;
  source: Source;
  createdChannel: boolean;
} {
  const aceId = normalizeAceId(input.acestreamId);
  if (!aceId) throw new CatalogError("El identificador tiene que ser 40 caracteres hexadecimales.");
  const name = input.name.trim();
  if (name.length < 1 || name.length > 80) throw new CatalogError("El nombre no vale.");
  const group = suggestGroup(name, input.group);
  if (group.length > 40) throw new CatalogError("El grupo es demasiado largo.");
  const quality = parseQuality(input.quality);
  const label = parseNullableText(input.label, "etiqueta", 40);
  const key = channelKey(name);
  const existing = catalog.channels.find((channel) => channelKey(channel.name) === key && channel.group === group);
  if (existing && catalog.sources.some((source) => source.channelId === existing.id && source.acestreamId === aceId)) {
    throw new CatalogError("Ese identificador ya está en el canal.", "duplicate");
  }

  const aliases = unique([name, ...(input.aliases ?? []), ...(existing?.aliases ?? [])]);
  const channel: Channel = existing
    ? { ...existing, aliases }
    : {
        id: globalThis.crypto.randomUUID(),
        name,
        aliases,
        group,
        broadcaster: parseNullableText(input.broadcaster, "emisora", 60),
        sports: [],
      };
  const source: Source = {
    id: globalThis.crypto.randomUUID(),
    channelId: channel.id,
    acestreamId: aceId,
    quality,
    label,
    priority: catalog.sources.filter((item) => item.channelId === channel.id).length,
    health: { checks: 0, ok: 0, lastOkAt: null },
  };
  const channels = existing
    ? catalog.channels.map((item) => (item.id === channel.id ? channel : item))
    : [...catalog.channels, channel];
  return {
    catalog: { ...catalog, channels, sources: [...catalog.sources, source] },
    channel,
    source,
    createdChannel: !existing,
  };
}

export function updateChannel(
  catalog: Catalog,
  id: string,
  patch: UpdateChannelRequest,
): { catalog: Catalog; channel: Channel } {
  const existing = catalog.channels.find((channel) => channel.id === id);
  if (!existing) throw new CatalogError("No existe ese canal.", "not_found");

  const name = patch.name === undefined ? existing.name : parseText(patch.name, "nombre", 1, 80);
  const group = patch.group === undefined ? existing.group : suggestGroup(name, patch.group);
  if (group.length < 1 || group.length > 40) throw new CatalogError("El grupo es demasiado largo.");
  const broadcaster = patch.broadcaster === undefined
    ? existing.broadcaster
    : parseNullableText(patch.broadcaster, "emisora", 60);
  const aliases = patch.aliases === undefined
    ? unique([name, ...existing.aliases])
    : unique(patch.aliases);
  const sports = patch.sports === undefined ? existing.sports : parseSports(patch.sports);

  const channel: Channel = {
    ...existing,
    name,
    group,
    broadcaster,
    aliases,
    sports,
  };

  return {
    catalog: {
      ...catalog,
      channels: catalog.channels.map((item) => (item.id === id ? channel : item)),
    },
    channel,
  };
}

export function addSource(
  catalog: Catalog,
  channelId: string,
  input: AddChannelSourceRequest,
): { catalog: Catalog; source: Source } {
  const channel = catalog.channels.find((item) => item.id === channelId);
  if (!channel) throw new CatalogError("No existe ese canal.", "not_found");
  const aceId = normalizeAceId(input.acestreamId);
  if (!aceId) throw new CatalogError("El identificador tiene que ser 40 caracteres hexadecimales.");
  if (catalog.sources.some((source) => source.channelId === channelId && source.acestreamId === aceId)) {
    throw new CatalogError("Ese identificador ya está en el canal.", "duplicate");
  }
  const channelSources = catalog.sources.filter((item) => item.channelId === channelId);
  const nextPriority = channelSources.reduce((max, item) => Math.max(max, item.priority), -1) + 1;
  const source: Source = {
    id: globalThis.crypto.randomUUID(),
    channelId,
    acestreamId: aceId,
    quality: parseQuality(input.quality),
    label: parseNullableText(input.label, "etiqueta", 40),
    priority: nextPriority,
    health: { checks: 0, ok: 0, lastOkAt: null },
  };
  return {
    catalog: { ...catalog, sources: [...catalog.sources, source] },
    source,
  };
}

export function updateSource(
  catalog: Catalog,
  id: string,
  patch: UpdateSourceRequest,
): { catalog: Catalog; source: Source } {
  const existing = catalog.sources.find((source) => source.id === id);
  if (!existing) throw new CatalogError("No existe esa fuente.", "not_found");

  const label = patch.label === undefined
    ? existing.label
    : parseNullableText(patch.label, "etiqueta", 40);
  const quality = patch.quality === undefined
    ? existing.quality
    : parseQuality(patch.quality);
  const priority = patch.priority === undefined
    ? existing.priority
    : parseNonNegativeInt(patch.priority, "prioridad");

  const source: Source = {
    ...existing,
    label,
    quality,
    priority,
  };

  return {
    catalog: {
      ...catalog,
      sources: catalog.sources.map((item) => (item.id === id ? source : item)),
    },
    source,
  };
}

export function reorderSources(catalog: Catalog, channelId: string, sourceIds: string[]): Catalog {
  if (!catalog.channels.some((channel) => channel.id === channelId)) {
    throw new CatalogError("No existe ese canal.", "not_found");
  }
  const existing = catalog.sources.filter((source) => source.channelId === channelId);
  const existingIds = new Set(existing.map((source) => source.id));
  const uniqueOrder = new Set(sourceIds);
  if (
    sourceIds.length !== existing.length
    || uniqueOrder.size !== existing.length
    || sourceIds.some((id) => !existingIds.has(id))
  ) {
    throw new CatalogError("La lista de fuentes no coincide con el canal.");
  }

  const orderMap = new Map<string, number>();
  sourceIds.forEach((id, index) => orderMap.set(id, index));

  return {
    ...catalog,
    sources: catalog.sources.map((source) => {
      const nextPriority = orderMap.get(source.id);
      if (nextPriority === undefined) return source;
      return { ...source, priority: nextPriority };
    }),
  };
}

/**
 * Reordena de forma estable las fuentes de cada canal incluido en `passedSourceIdsByChannel`,
 * colocando primero las que superaron la comprobación real (HTTP 200 + #EXTM3U) y después el resto.
 * Nunca elimina, duplica ni modifica identificadores, hashes o metadatos; solo actualiza orden y priority
 * cuando el orden lógico del canal cambia realmente.
 */
export function promoteVerifiedSources(
  catalog: Catalog,
  passedSourceIdsByChannel: ReadonlyMap<string, ReadonlySet<string>>,
): { catalog: Catalog; changed: boolean } {
  if (passedSourceIdsByChannel.size === 0 || catalog.sources.length === 0) {
    return { catalog, changed: false };
  }

  let nextSources: Source[] | null = null;

  for (const [channelId, passedIds] of passedSourceIdsByChannel) {
    if (passedIds.size === 0) continue;

    const slots: Array<{ slotIndex: number; source: Source }> = [];
    for (let i = 0; i < catalog.sources.length; i += 1) {
      const source = catalog.sources[i];
      if (source && source.channelId === channelId) {
        slots.push({ slotIndex: i, source });
      }
    }
    if (slots.length <= 1) continue;

    // Respetar el orden lógico vigente (priority ascendente, estable por posición original).
    const logical = slots
      .slice()
      .sort((a, b) => (a.source.priority !== b.source.priority
        ? a.source.priority - b.source.priority
        : a.slotIndex - b.slotIndex));

    const passed: Source[] = [];
    const others: Source[] = [];
    for (const entry of logical) {
      if (passedIds.has(entry.source.id)) {
        passed.push(entry.source);
      } else {
        others.push(entry.source);
      }
    }

    if (passed.length === 0 || passed.length === logical.length) continue;

    const ordered = [...passed, ...others];
    const orderChanged = ordered.some((source, idx) => source.id !== logical[idx]?.source.id);
    if (!orderChanged) continue;

    if (!nextSources) {
      nextSources = catalog.sources.slice();
    }
    for (let idx = 0; idx < slots.length; idx += 1) {
      const slot = slots[idx]!;
      const source = ordered[idx]!;
      nextSources[slot.slotIndex] = source.priority === idx
        ? source
        : { ...source, priority: idx };
    }
  }

  if (!nextSources) {
    return { catalog, changed: false };
  }
  return {
    catalog: {
      ...catalog,
      sources: nextSources,
    },
    changed: true,
  };
}

export function removeSource(catalog: Catalog, id: string): Catalog {
  const target = catalog.sources.find((source) => source.id === id);
  if (!target) throw new CatalogError("No existe esa fuente.", "not_found");
  const siblings = catalog.sources.filter((source) => source.channelId === target.channelId);
  if (siblings.length <= 1) {
    throw new CatalogError("No se puede borrar la última fuente del canal.", "last_source");
  }

  const remainingSiblings = siblings
    .filter((source) => source.id !== id)
    .sort((a, b) => (a.priority !== b.priority ? a.priority - b.priority : a.id.localeCompare(b.id)));
  const compacted = new Map<string, number>();
  remainingSiblings.forEach((source, index) => compacted.set(source.id, index));

  return {
    ...catalog,
    sources: catalog.sources
      .filter((source) => source.id !== id)
      .map((source) => {
        const nextPriority = compacted.get(source.id);
        return nextPriority === undefined ? source : { ...source, priority: nextPriority };
      }),
  };
}

export function recordSourceHealth(
  catalog: Catalog,
  id: string,
  ok: boolean,
  atIso?: string,
): { catalog: Catalog; source: Source } {
  const existing = catalog.sources.find((source) => source.id === id);
  if (!existing) throw new CatalogError("No existe esa fuente.", "not_found");

  let lastOkAt = existing.health.lastOkAt;
  if (ok) {
    const stamp = atIso ?? new Date().toISOString();
    if (Number.isNaN(new Date(stamp).getTime())) {
      throw new CatalogError("lastOkAt no es una fecha.");
    }
    lastOkAt = stamp;
  }

  const source: Source = {
    ...existing,
    health: {
      checks: existing.health.checks + 1,
      ok: existing.health.ok + (ok ? 1 : 0),
      lastOkAt,
    },
  };

  return {
    catalog: {
      ...catalog,
      sources: catalog.sources.map((item) => (item.id === id ? source : item)),
    },
    source,
  };
}

export function addEvent(
  catalog: Catalog,
  input: EventInput,
): { catalog: Catalog; event: AgendaEvent } {
  const event = buildEvent(input);
  if (catalog.events.some((item) => item.id === event.id)) {
    throw new CatalogError("Ese evento ya existe.", "duplicate");
  }
  return {
    catalog: {
      ...catalog,
      events: [...catalog.events, event],
    },
    event,
  };
}

export function replaceEventsBySource(
  catalog: Catalog,
  source: string,
  inputs: readonly EventInput[],
): { catalog: Catalog; source: string; count: number } {
  const normalizedSource = parseText(source, "fuente del evento", 1, 80);
  const kept = catalog.events.filter((event) => event.source !== normalizedSource);
  const usedIds = new Set(kept.map((event) => event.id));
  const nextEvents: AgendaEvent[] = [];

  for (const input of inputs) {
    const event = buildEvent({ ...input, source: normalizedSource });
    if (usedIds.has(event.id)) {
      throw new CatalogError("Hay identificadores de evento duplicados.", "duplicate");
    }
    usedIds.add(event.id);
    nextEvents.push(event);
  }

  return {
    catalog: {
      ...catalog,
      events: [...kept, ...nextEvents],
    },
    source: normalizedSource,
    count: nextEvents.length,
  };
}

export function removeEvent(catalog: Catalog, id: string): Catalog {
  if (!catalog.events.some((event) => event.id === id)) {
    throw new CatalogError("No existe ese evento.", "not_found");
  }
  return {
    ...catalog,
    events: catalog.events.filter((event) => event.id !== id),
  };
}

export type ImportM3uOptions = {
  /** Si es true, admite además canales HLS en directo (.m3u8 http/https sin credenciales). */
  allowHls?: boolean;
  /** Lista opcional de group-title permitidos (sin distinguir mayúsculas, tras trim). */
  groups?: readonly string[];
};

export function importM3u(
  catalog: Catalog,
  text: string,
  options: ImportM3uOptions = {},
): {
  catalog: Catalog;
  addedChannels: number;
  addedSources: number;
  skipped: number;
} {
  const parsed = parseM3u(text, options);
  let next = catalog;
  let addedChannels = 0;
  let addedSources = 0;
  let skipped = parsed.skipped;

  const existingAceIds = new Set<string>();
  const existingHlsUrls = new Set<string>();
  for (const source of catalog.sources) {
    if (source.acestreamId) existingAceIds.add(source.acestreamId.toLowerCase());
    if (source.hlsUrl) existingHlsUrls.add(source.hlsUrl);
  }

  for (const entry of parsed.entries) {
    if (entry.kind === "hls" && entry.hlsUrl) {
      if (existingHlsUrls.has(entry.hlsUrl)) {
        skipped += 1;
        continue;
      }
      const name = entry.name.trim();
      if (name.length < 1 || name.length > 80) {
        skipped += 1;
        continue;
      }
      const group = suggestGroup(name, entry.group);
      if (group.length > 40) {
        skipped += 1;
        continue;
      }
      const key = channelKey(name);
      const existing = next.channels.find((channel) => channelKey(channel.name) === key && channel.group === group);
      const aliases = unique([name, ...entry.aliases, ...(existing?.aliases ?? [])]);
      const channel: Channel = existing
        ? { ...existing, aliases }
        : {
            id: globalThis.crypto.randomUUID(),
            name,
            aliases,
            group,
            broadcaster: null,
            sports: [],
          };
      const source: Source = {
        id: globalThis.crypto.randomUUID(),
        channelId: channel.id,
        acestreamId: "",
        kind: "hls",
        hlsUrl: entry.hlsUrl,
        quality: entry.quality,
        label: null,
        priority: next.sources.filter((item) => item.channelId === channel.id).length,
        health: { checks: 0, ok: 0, lastOkAt: null },
      };
      const channels = existing
        ? next.channels.map((item) => (item.id === channel.id ? channel : item))
        : [...next.channels, channel];
      next = { ...next, channels, sources: [...next.sources, source] };
      existingHlsUrls.add(entry.hlsUrl);
      if (!existing) addedChannels += 1;
      addedSources += 1;
      continue;
    }

    if (existingAceIds.has(entry.aceId)) {
      skipped += 1;
      continue;
    }

    try {
      const added = addChannel(next, {
        name: entry.name,
        group: entry.group,
        aliases: entry.aliases,
        acestreamId: entry.aceId,
        quality: entry.quality,
      });
      next = added.catalog;
      existingAceIds.add(entry.aceId);
      if (added.createdChannel) addedChannels += 1;
      addedSources += 1;
    } catch (error) {
      if (error instanceof CatalogError && error.code === "duplicate") {
        skipped += 1;
        continue;
      }
      throw error;
    }
  }
  return { catalog: next, addedChannels, addedSources, skipped };
}

export function removeChannel(catalog: Catalog, id: string): Catalog {
  if (!catalog.channels.some((channel) => channel.id === id)) {
    throw new CatalogError("No existe ese canal.", "not_found");
  }
  return {
    ...catalog,
    channels: catalog.channels.filter((channel) => channel.id !== id),
    sources: catalog.sources.filter((source) => source.channelId !== id),
  };
}

function buildEvent(input: EventInput): AgendaEvent {
  const id = input.id ?? globalThis.crypto.randomUUID();
  if (!UUID_RE.test(id)) throw new CatalogError("Identificador de evento no válido.");
  if (!(SPORTS as readonly string[]).includes(input.sport)) {
    throw new CatalogError("deporte no válido.");
  }
  const timeKnown = input.timeKnown === true;
  const startsAt = typeof input.startsAt === "string" ? input.startsAt.trim() : "";
  if (timeKnown) {
    if (parseIsoTimestampMs(startsAt) === null) {
      throw new CatalogError("startsAt tiene que ser un instante UTC.");
    }
  } else if (!isValidCalendarDate(startsAt)) {
    throw new CatalogError("Sin hora, startsAt es una fecha YYYY-MM-DD.");
  }
  const confidence = input.confidence ?? "confirmed";
  if (confidence !== "confirmed" && confidence !== "tentative") {
    throw new CatalogError("confidence no válida.");
  }
  const durationEstMin = input.durationEstMin == null
    ? null
    : parseNonNegativeInt(input.durationEstMin, "duración");

  return {
    id,
    sport: input.sport,
    competition: parseText(input.competition, "competición", 1, 80),
    title: parseText(input.title, "título", 1, 120),
    home: parseNullableText(input.home, "local", 80),
    away: parseNullableText(input.away, "visitante", 80),
    startsAt,
    timeKnown,
    durationEstMin,
    broadcasters: unique(input.broadcasters ?? []),
    source: parseText(input.source ?? "manual", "fuente del evento", 1, 80),
    confidence,
  };
}

function parseText(value: string, label: string, min: number, max: number): string {
  const text = value.trim();
  if (text.length < min || text.length > max) {
    throw new CatalogError(`${label} fuera de tamaño.`);
  }
  return text;
}

function parseNullableText(value: string | null | undefined, label: string, max: number): string | null {
  if (value == null || value.trim() === "") return null;
  return parseText(value, label, 1, max);
}

function parseSports(values: readonly Sport[]): Sport[] {
  const seen = new Set<Sport>();
  const result: Sport[] = [];
  for (const item of values) {
    if (!(SPORTS as readonly string[]).includes(item)) {
      throw new CatalogError("deporte no válido.");
    }
    if (!seen.has(item)) {
      seen.add(item);
      result.push(item);
    }
  }
  return result;
}

function parseNonNegativeInt(value: number, label: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new CatalogError(`${label} tiene que ser un entero positivo.`);
  }
  return value;
}

function parseQuality(value: string | null | undefined): Quality | null {
  if (value == null || value.trim() === "") return null;
  if ((QUALITIES as readonly string[]).includes(value)) return value as Quality;
  throw new CatalogError("calidad no válida.");
}

function unique(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    const text = value.trim();
    if (!text || seen.has(text)) continue;
    seen.add(text);
    result.push(text);
  }
  return result;
}
