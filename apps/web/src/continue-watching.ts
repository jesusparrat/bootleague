import type { Catalog, Channel, Source } from "@bootleague/domain";
import { LAST_CHANNEL_KEY } from "./constants.ts";
import { firstPlayableSource, isPlayableSource } from "./playable-source.ts";
import type { SessionStores } from "./session.ts";

export type LastChannelRef = {
  channelId: string;
  sourceId: string;
};

export type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

const absentStorage: StorageLike = {
  getItem: () => null,
  setItem: () => undefined,
  removeItem: () => undefined,
};

function browserLocal(): StorageLike {
  if (typeof globalThis.localStorage === "undefined") return absentStorage;
  return globalThis.localStorage;
}

export function readLastChannel(storage: StorageLike = browserLocal()): LastChannelRef | null {
  try {
    const raw = storage.getItem(LAST_CHANNEL_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    const record = parsed as Record<string, unknown>;
    const channelId = record.channelId;
    const sourceId = record.sourceId;
    if (typeof channelId !== "string" || typeof sourceId !== "string") return null;
    if (!channelId.trim() || !sourceId.trim()) return null;
    return { channelId, sourceId };
  } catch {
    return null;
  }
}

export function writeLastChannel(ref: LastChannelRef, storage: StorageLike = browserLocal()): void {
  try {
    storage.setItem(LAST_CHANNEL_KEY, JSON.stringify(ref));
  } catch {
    // Almacenamiento bloqueado: se ignora sin romper la reproducción.
  }
}

export function clearLastChannel(storage: StorageLike = browserLocal()): void {
  try {
    storage.removeItem(LAST_CHANNEL_KEY);
  } catch {
    // Nada que limpiar.
  }
}

/** También limpia al cerrar sesión, reutilizando el mismo almacenamiento que el token. */
export function clearLastChannelFromSession(stores: SessionStores): void {
  clearLastChannel(stores.local);
}

export type ContinueTarget = {
  channel: Channel;
  source: Source;
};

/**
 * Resuelve el último canal guardado frente al catálogo actual.
 * Si la fuente guardada falta o es HLS directo, usa la primera Acestream reproducible del canal.
 */
export function resolveContinueTarget(
  catalog: Catalog,
  saved: LastChannelRef | null,
): ContinueTarget | null {
  if (!saved) return null;
  const channel = catalog.channels.find((item) => item.id === saved.channelId);
  if (!channel) return null;
  const channelSources = catalog.sources.filter((item) => item.channelId === channel.id);
  const playable = channelSources.filter(isPlayableSource);
  if (playable.length === 0) return null;
  const preferred = channelSources.find((item) => item.id === saved.sourceId);
  if (preferred && isPlayableSource(preferred)) {
    return { channel, source: preferred };
  }
  const fallback = firstPlayableSource(channelSources);
  return fallback ? { channel, source: fallback } : null;
}