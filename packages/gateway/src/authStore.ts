import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { chmodSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Clock } from "./clock.ts";

const META_HMAC_KEY = "hls_hmac_secret";
export const LAST_SEEN_THROTTLE_MS = 60_000;
export const LAST_SEEN_WRITES_MAX = 256;

export type DeviceRole = "admin" | "lector";

export type AuthContext = {
  role: DeviceRole;
  deviceId: string;
  isMaster: boolean;
};

export type PublicDevice = {
  id: string;
  name: string;
  role: DeviceRole;
  createdAt: string;
  lastSeenAt: string | null;
  revokedAt: string | null;
};

export type ResolveAuthResult =
  | { ok: true; ctx: AuthContext }
  | { ok: false; status: 401; error: string };

export type CreateDeviceResult = {
  deviceId: string;
  token: string;
};

export type RevokeDeviceResult =
  | { ok: true; status: 200 }
  | { ok: false; status: 400; error: string }
  | { ok: false; status: 404; error: string }
  | { ok: false; status: 409; error: string };

export type DevicePatch = {
  name?: string;
  role?: DeviceRole;
};

export type UpdateDeviceResult =
  | { ok: true; status: 200; device: PublicDevice }
  | { ok: false; status: 400; error: string }
  | { ok: false; status: 404; error: string }
  | { ok: false; status: 409; error: string };

export type DeviceAdminMutationOptions = {
  allowLastAdmin?: boolean;
};

export type AuthStore = {
  resolveBearer(authorization: string | undefined, masterToken: string): ResolveAuthResult;
  touchLastSeen(deviceId: string, nowMs: number): void;
  getHmacSecret(): Buffer;
  createLectorDevice(name: string, createdAtIso: string): CreateDeviceResult;
  listDevices(): PublicDevice[];
  revokeDevice(id: string, revokedAtIso: string, opts?: DeviceAdminMutationOptions): RevokeDeviceResult;
  updateDevice(id: string, patch: DevicePatch, opts?: DeviceAdminMutationOptions): UpdateDeviceResult;
  activeDeviceRole(deviceId: string): DeviceRole | null;
  close(): void;
};

const lastSeenWritesByStore = new WeakMap<AuthStore, Map<string, number>>();

export function defaultAuthDbPath(catalogPath: string): string {
  return path.join(path.dirname(catalogPath), "auth.db");
}

/**
 * En POSIX deja auth.db y los sidecars WAL en 0600. Ignora ENOENT (el sidecar
 * puede no existir aún). Cualquier otro fallo de chmod se propaga.
 * En `:memory:` no hay ficheros. En Windows chmod no replica el modo POSIX.
 */
function restrictAuthDbFiles(dbPath: string): void {
  if (dbPath === ":memory:") return;
  for (const filePath of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
    try {
      chmodSync(filePath, 0o600);
    } catch (error) {
      const code = error && typeof error === "object" && "code" in error
        ? (error as NodeJS.ErrnoException).code
        : undefined;
      if (code === "ENOENT") continue;
      throw error;
    }
  }
}

const BUSY_TIMEOUT_MS = 5_000;
const SQLITE_BUSY = 5;
const SQLITE_LOCKED = 6;

function isSqliteBusyError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const err = error as { errcode?: unknown; code?: unknown; message?: unknown };
  if (typeof err.errcode === "number") {
    const baseCode = err.errcode & 0xff;
    if (baseCode === SQLITE_BUSY || baseCode === SQLITE_LOCKED) return true;
  }
  return err.code === "ERR_SQLITE_ERROR" && typeof err.message === "string" && /database is locked/i.test(err.message);
}

function enableWalWithRetry(db: DatabaseSync, timeoutMs = BUSY_TIMEOUT_MS): void {
  const deadline = Date.now() + timeoutMs;
  const sleepBuf = new Int32Array(new SharedArrayBuffer(4));
  while (true) {
    try {
      db.exec("PRAGMA journal_mode = WAL;");
      return;
    } catch (error) {
      if (!isSqliteBusyError(error)) throw error;
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw error;
      Atomics.wait(sleepBuf, 0, 0, Math.min(25, remaining));
    }
  }
}

export function createAuthStore(opts: {
  dbPath: string;
  clock: Clock;
}): AuthStore {
  const db = new DatabaseSync(opts.dbPath);
  try {
    db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS};`);
    enableWalWithRetry(db, BUSY_TIMEOUT_MS);
    db.exec("PRAGMA foreign_keys = ON;");
    db.exec("PRAGMA synchronous = FULL;");

    db.exec(`
      CREATE TABLE IF NOT EXISTS devices (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        role TEXT NOT NULL CHECK(role IN ('admin','lector')),
        token_hash TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL,
        last_seen_at TEXT,
        revoked_at TEXT
      );
      CREATE TABLE IF NOT EXISTS meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);

    const secretBytes = randomBytes(32).toString("base64url");
    db.prepare("INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)").run(META_HMAC_KEY, secretBytes);
    restrictAuthDbFiles(opts.dbPath);
  } catch (error) {
    db.close();
    throw error;
  }

  const lastSeenWrites = new Map<string, number>();

  function pruneStaleLastSeenWrites(nowMs: number): void {
    for (const [deviceId, writtenAt] of lastSeenWrites) {
      if (nowMs - writtenAt >= LAST_SEEN_THROTTLE_MS) {
        lastSeenWrites.delete(deviceId);
      }
    }
  }

  function capLastSeenWrites(): void {
    if (lastSeenWrites.size <= LAST_SEEN_WRITES_MAX) return;
    const oldestFirst = [...lastSeenWrites.entries()].sort((a, b) => a[1] - b[1]);
    for (const [deviceId] of oldestFirst) {
      if (lastSeenWrites.size <= LAST_SEEN_WRITES_MAX) break;
      lastSeenWrites.delete(deviceId);
    }
  }

  function hashToken(token: string): string {
    return createHash("sha256").update(token, "utf8").digest("hex");
  }

  function readPublicDevice(id: string): PublicDevice | undefined {
    const row = db
      .prepare(
        "SELECT id, name, role, created_at, last_seen_at, revoked_at FROM devices WHERE id = ? LIMIT 1",
      )
      .get(id) as {
      id: string;
      name: string;
      role: DeviceRole;
      created_at: string;
      last_seen_at: string | null;
      revoked_at: string | null;
    } | undefined;
    if (!row) return undefined;
    return {
      id: row.id,
      name: row.name,
      role: row.role,
      createdAt: row.created_at,
      lastSeenAt: row.last_seen_at,
      revokedAt: row.revoked_at,
    };
  }

  function countActiveAdmins(): number {
    const row = db
      .prepare(
        "SELECT COUNT(*) AS n FROM devices WHERE role = 'admin' AND revoked_at IS NULL",
      )
      .get() as { n: number };
    return row.n;
  }

  function safeEqualStrings(presented: string, expected: string): boolean {
    const left = Buffer.from(presented);
    const right = Buffer.from(expected);
    if (left.length !== right.length) {
      timingSafeEqual(right, right);
      return false;
    }
    return timingSafeEqual(left, right);
  }

  const store: AuthStore = {
    resolveBearer(authorization, masterToken) {
      if (!authorization?.startsWith("Bearer ")) {
        return { ok: false, status: 401, error: "No autorizado." };
      }
      const presented = authorization.slice("Bearer ".length);
      if (safeEqualStrings(presented, masterToken)) {
        return {
          ok: true,
          ctx: { role: "admin", deviceId: "master", isMaster: true },
        };
      }
      const tokenHash = hashToken(presented);
      const row = db
        .prepare(
          "SELECT id, role, revoked_at FROM devices WHERE token_hash = ? LIMIT 1",
        )
        .get(tokenHash) as { id: string; role: DeviceRole; revoked_at: string | null } | undefined;
      if (!row || row.revoked_at) {
        return { ok: false, status: 401, error: "No autorizado." };
      }
      return {
        ok: true,
        ctx: {
          role: row.role,
          deviceId: row.id,
          isMaster: false,
        },
      };
    },

    touchLastSeen(deviceId, nowMs) {
      if (deviceId === "master") return;
      pruneStaleLastSeenWrites(nowMs);
      const last = lastSeenWrites.get(deviceId) ?? 0;
      if (nowMs - last < LAST_SEEN_THROTTLE_MS) return;
      lastSeenWrites.set(deviceId, nowMs);
      capLastSeenWrites();
      const iso = new Date(nowMs).toISOString();
      db.prepare("UPDATE devices SET last_seen_at = ? WHERE id = ? AND revoked_at IS NULL").run(iso, deviceId);
    },

    getHmacSecret() {
      const row = db
        .prepare("SELECT value FROM meta WHERE key = ? LIMIT 1")
        .get(META_HMAC_KEY) as { value: string } | undefined;
      if (!row?.value) throw new Error("Secreto HLS no inicializado.");
      return Buffer.from(row.value, "base64url");
    },

    createLectorDevice(name, createdAtIso) {
      const token = randomBytes(32).toString("base64url");
      const deviceId = randomUUID();
      const tokenHash = hashToken(token);
      db.prepare(
        "INSERT INTO devices (id, name, role, token_hash, created_at) VALUES (?, ?, 'lector', ?, ?)",
      ).run(deviceId, name, tokenHash, createdAtIso);
      return { deviceId, token };
    },

    listDevices() {
      const rows = db
        .prepare(
          "SELECT id, name, role, created_at, last_seen_at, revoked_at FROM devices ORDER BY created_at ASC",
        )
        .all() as Array<{
        id: string;
        name: string;
        role: DeviceRole;
        created_at: string;
        last_seen_at: string | null;
        revoked_at: string | null;
      }>;
      return rows.map((row) => ({
        id: row.id,
        name: row.name,
        role: row.role,
        createdAt: row.created_at,
        lastSeenAt: row.last_seen_at,
        revokedAt: row.revoked_at,
      }));
    },

    revokeDevice(id, revokedAtIso, opts) {
      if (id === "master") {
        return { ok: false, status: 400, error: "No se puede revocar el dispositivo maestro." };
      }
      db.exec("BEGIN IMMEDIATE");
      try {
        const current = db
          .prepare("SELECT id, role, revoked_at FROM devices WHERE id = ? LIMIT 1")
          .get(id) as { id: string; role: DeviceRole; revoked_at: string | null } | undefined;
        if (!current) {
          db.exec("ROLLBACK");
          return { ok: false, status: 404, error: "No existe ese dispositivo." };
        }
        if (current.revoked_at) {
          db.exec("COMMIT");
          return { ok: true, status: 200 };
        }
        if (!opts?.allowLastAdmin && current.role === "admin" && countActiveAdmins() <= 1) {
          db.exec("ROLLBACK");
          return {
            ok: false,
            status: 409,
            error: "No se puede revocar el último administrador registrado.",
          };
        }
        db.prepare("UPDATE devices SET revoked_at = ? WHERE id = ?").run(revokedAtIso, id);
        lastSeenWrites.delete(id);
        db.exec("COMMIT");
        return { ok: true, status: 200 };
      } catch {
        db.exec("ROLLBACK");
        throw new Error("No se ha podido revocar el dispositivo.");
      }
    },

    updateDevice(id, patch, opts) {
      if (id === "master") {
        return { ok: false, status: 400, error: "No se puede editar el dispositivo maestro." };
      }
      if (patch.name === undefined && patch.role === undefined) {
        return { ok: false, status: 400, error: "Indica name o role." };
      }
      db.exec("BEGIN IMMEDIATE");
      try {
        const current = db
          .prepare("SELECT id, role, revoked_at FROM devices WHERE id = ? LIMIT 1")
          .get(id) as { id: string; role: DeviceRole; revoked_at: string | null } | undefined;
        if (!current || current.revoked_at) {
          db.exec("ROLLBACK");
          return { ok: false, status: 404, error: "No existe ese dispositivo." };
        }
        if (!opts?.allowLastAdmin && current.role === "admin" && patch.role === "lector" && countActiveAdmins() <= 1) {
          db.exec("ROLLBACK");
          return {
            ok: false,
            status: 409,
            error: "No se puede degradar el último administrador registrado.",
          };
        }
        if (patch.name !== undefined && patch.role !== undefined) {
          db.prepare("UPDATE devices SET name = ?, role = ? WHERE id = ? AND revoked_at IS NULL")
            .run(patch.name, patch.role, id);
        } else if (patch.name !== undefined) {
          db.prepare("UPDATE devices SET name = ? WHERE id = ? AND revoked_at IS NULL")
            .run(patch.name, id);
        } else if (patch.role !== undefined) {
          db.prepare("UPDATE devices SET role = ? WHERE id = ? AND revoked_at IS NULL")
            .run(patch.role, id);
        }
        const device = readPublicDevice(id);
        if (!device || device.revokedAt) {
          db.exec("ROLLBACK");
          return { ok: false, status: 404, error: "No existe ese dispositivo." };
        }
        db.exec("COMMIT");
        return { ok: true, status: 200, device };
      } catch {
        db.exec("ROLLBACK");
        throw new Error("No se ha podido actualizar el dispositivo.");
      }
    },

    activeDeviceRole(deviceId) {
      if (deviceId === "master") return "admin";
      const row = db
        .prepare("SELECT role FROM devices WHERE id = ? AND revoked_at IS NULL LIMIT 1")
        .get(deviceId) as { role: DeviceRole } | undefined;
      return row?.role ?? null;
    },

    close() {
      db.close();
    },
  };

  lastSeenWritesByStore.set(store, lastSeenWrites);
  return store;
}

/** Solo tests: tamaño del mapa de throttling de last_seen_at. */
export function lastSeenWritesSizeForTest(store: AuthStore): number {
  return lastSeenWritesByStore.get(store)?.size ?? 0;
}

const ZERO_WIDTH = new Set([0x200b, 0x200c, 0x200d, 0xfeff]);
export const DEVICE_NAME_MAX = 80;

function stripDeviceName(raw: string): string {
  const withoutControls = [...raw]
    .map((ch) => {
      const code = ch.codePointAt(0) ?? 0;
      if (ZERO_WIDTH.has(code)) return "";
      if (code === 0x09 || code === 0x0a || code === 0x0b || code === 0x0c || code === 0x0d) return " ";
      if (code < 0x20 || code === 0x7f) return "";
      return ch;
    })
    .join("");
  return withoutControls.trim().replace(/\s+/g, " ");
}

/** Nombre de dispositivo seguro para emparejamiento. */
export function sanitizeDeviceName(raw: unknown): string {
  if (typeof raw !== "string") return "Dispositivo";
  const trimmed = stripDeviceName(raw);
  if (!trimmed) return "Dispositivo";
  return trimmed.slice(0, DEVICE_NAME_MAX);
}

function hasControlOrZeroWidth(raw: string): boolean {
  for (const ch of raw) {
    const code = ch.codePointAt(0) ?? 0;
    if (ZERO_WIDTH.has(code)) return true;
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/** Nombre válido para PATCH: recortado, sin controles ni ancho cero y de 1 a 80 caracteres. */
export function normalizeDeviceName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  if (hasControlOrZeroWidth(raw)) return null;
  const trimmed = raw.trim().replace(/\s+/g, " ");
  if (!trimmed || trimmed.length > DEVICE_NAME_MAX) return null;
  return trimmed;
}
