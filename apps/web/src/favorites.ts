export const FAVORITES_STORAGE_KEY = "bootleague.channel-favorites.v1";

const MAX_FAVORITES = 500;
const MAX_ID_LENGTH = 128;

type StorageReader = Pick<Storage, "getItem">;
type StorageWriter = Pick<Storage, "setItem">;

function defaultStorage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

export function sanitizeFavoriteIds(values: Iterable<unknown>): Set<string> {
  const out = new Set<string>();
  for (const item of values) {
    if (out.size >= MAX_FAVORITES) break;
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed || trimmed.length > MAX_ID_LENGTH) continue;
    out.add(trimmed);
  }
  return out;
}

/**
 * Lee y valida los IDs de canales favoritos almacenados localmente en este dispositivo.
 * Ante datos corruptos o almacenamiento inaccesible devuelve un conjunto vacío sin lanzar.
 */
export function readFavoriteChannelIds(storage: StorageReader | null = defaultStorage()): Set<string> {
  if (!storage) return new Set();
  let raw: string | null = null;
  try {
    raw = storage.getItem(FAVORITES_STORAGE_KEY);
  } catch {
    return new Set();
  }
  if (!raw) return new Set();
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return sanitizeFavoriteIds(parsed);
  } catch {
    return new Set();
  }
}

/**
 * Persiste los IDs de canales favoritos únicamente en localStorage del dispositivo (nunca en catalog.json).
 */
export function saveFavoriteChannelIds(
  ids: Iterable<string>,
  storage: StorageWriter | null = defaultStorage(),
): Set<string> {
  const clean = sanitizeFavoriteIds(ids);
  if (storage) {
    try {
      storage.setItem(FAVORITES_STORAGE_KEY, JSON.stringify([...clean]));
    } catch {
      // Modo privado o cuota agotada: se mantiene en memoria para la sesión actual.
    }
  }
  return clean;
}

export function toggleFavoriteChannelId(
  current: ReadonlySet<string>,
  channelId: string,
  storage: StorageWriter | null = defaultStorage(),
): Set<string> {
  const trimmed = channelId.trim();
  if (!trimmed || trimmed.length > MAX_ID_LENGTH) return sanitizeFavoriteIds(current);
  const next = sanitizeFavoriteIds(current);
  if (next.has(trimmed)) {
    next.delete(trimmed);
  } else {
    next.add(trimmed);
  }
  return saveFavoriteChannelIds(next, storage);
}
