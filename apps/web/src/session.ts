import { TOKEN_KEY } from "./constants.ts";

export type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export type SessionStores = {
  local: StorageLike;
  session: StorageLike;
};

function browserStores(): SessionStores {
  return { local: localStorage, session: sessionStorage };
}

/** Lee la clave guardada: primero localStorage (recordada), luego sessionStorage. */
export function loadToken(stores: SessionStores = browserStores()): string | null {
  try {
    return stores.local.getItem(TOKEN_KEY) || stores.session.getItem(TOKEN_KEY) || null;
  } catch {
    return null;
  }
}

/** Guarda la clave en un solo sitio según `remember`, limpiando el otro. */
export function saveToken(
  token: string,
  remember: boolean,
  stores: SessionStores = browserStores(),
): void {
  const keep = remember ? stores.local : stores.session;
  const drop = remember ? stores.session : stores.local;
  try {
    drop.removeItem(TOKEN_KEY);
    keep.setItem(TOKEN_KEY, token);
  } catch {
    // Almacenamiento bloqueado (modo privado): la sesión vive solo en memoria.
  }
}

export function clearToken(stores: SessionStores = browserStores()): void {
  try {
    stores.local.removeItem(TOKEN_KEY);
    stores.session.removeItem(TOKEN_KEY);
  } catch {
    // Nada que limpiar.
  }
}
