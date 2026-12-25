import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { chmodSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Clock } from "./clock.ts";

const META_HMAC_KEY = "hls_hmac_secret";
const LAST_SEEN_THROTTLE_MS = 60_000;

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

export type AuthStore = {
  resolveBearer(authorization: string | undefined, masterToken: string): ResolveAuthResult;
  touchLastSeen(deviceId: string, nowMs: number): void;
  getHmacSecret(): Buffer;
  createLectorDevice(name: string, createdAtIso: string): CreateDeviceResult;
  listDevices(): PublicDevice[];
  revokeDevice(id: string, revokedAtIso: string): RevokeDeviceResult;
  isDeviceActive(deviceId: string): boolean;
  close(): void;
};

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

export function createAuthStore(opts: {
  dbPath: string;
  clock: Clock;
}): AuthStore {
  const db = new DatabaseSync(opts.dbPath);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec("PRAGMA synchronous = FULL;");
  db.exec("PRAGMA busy_timeout = 5000;");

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

  const lastSeenWrites = new Map<string, number>();

  function hashToken(token: string): string {
    return createHash("sha256").update(token, "utf8").digest("hex");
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

  return {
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
      const last = lastSeenWrites.get(deviceId) ?? 0;
      if (nowMs - last < LAST_SEEN_THROTTLE_MS) return;
      lastSeenWrites.set(deviceId, nowMs);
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

    revokeDevice(id, revokedAtIso) {
      if (id === "master") {
        return { ok: false, status: 400, error: "No se puede revocar el dispositivo maestro." };
      }
      const existing = db
        .prepare("SELECT id, role, revoked_at FROM devices WHERE id = ? LIMIT 1")
        .get(id) as { id: string; role: DeviceRole; revoked_at: string | null } | undefined;
      if (!existing) {
        return { ok: false, status: 404, error: "No existe ese dispositivo." };
      }
      if (existing.revoked_at) {
        return { ok: true, status: 200 };
      }
      if (existing.role === "admin") {
        const adminCount = db
          .prepare(
            "SELECT COUNT(*) AS n FROM devices WHERE role = 'admin' AND revoked_at IS NULL",
          )
          .get() as { n: number };
        if (adminCount.n <= 1) {
          return {
            ok: false,
            status: 409,
            error: "No se puede revocar el último administrador registrado.",
          };
        }
      }
      db.exec("BEGIN IMMEDIATE");
      try {
        if (existing.role === "admin") {
          const again = db
            .prepare(
              "SELECT COUNT(*) AS n FROM devices WHERE role = 'admin' AND revoked_at IS NULL",
            )
            .get() as { n: number };
          if (again.n <= 1) {
            db.exec("ROLLBACK");
            return {
              ok: false,
              status: 409,
              error: "No se puede revocar el último administrador registrado.",
            };
          }
        }
        db.prepare("UPDATE devices SET revoked_at = ? WHERE id = ?").run(revokedAtIso, id);
        db.exec("COMMIT");
        return { ok: true, status: 200 };
      } catch {
        db.exec("ROLLBACK");
        throw new Error("No se ha podido revocar el dispositivo.");
      }
    },

    isDeviceActive(deviceId) {
      if (deviceId === "master") return true;
      const row = db
        .prepare("SELECT revoked_at FROM devices WHERE id = ? LIMIT 1")
        .get(deviceId) as { revoked_at: string | null } | undefined;
      return Boolean(row && !row.revoked_at);
    },

    close() {
      db.close();
    },
  };
}

const ZERO_WIDTH = new Set([0x200b, 0x200c, 0x200d, 0xfeff]);

/** Nombre de dispositivo seguro para emparejamiento. */
export function sanitizeDeviceName(raw: unknown): string {
  if (typeof raw !== "string") return "Dispositivo";
  const withoutControls = [...raw]
    .map((ch) => {
      const code = ch.codePointAt(0) ?? 0;
      if (ZERO_WIDTH.has(code)) return "";
      if (code === 0x09 || code === 0x0a || code === 0x0b || code === 0x0c || code === 0x0d) return " ";
      if (code < 0x20 || code === 0x7f) return "";
      return ch;
    })
    .join("");
  const trimmed = withoutControls.trim().replace(/\s+/g, " ");
  if (!trimmed) return "Dispositivo";
  return trimmed.slice(0, 80);
}
