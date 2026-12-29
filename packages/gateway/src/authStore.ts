import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import { chmodSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Clock } from "./clock.ts";
import {
  DEVICE_FLOW_MIN_POLL_INTERVAL_MS,
  DEVICE_FLOW_POLL_INTERVAL_SEC,
  DEVICE_FLOW_TTL_MS,
  generateDeviceUserCode,
} from "./deviceFlow.ts";

const META_HMAC_KEY = "hls_hmac_secret";
const META_SESSION_HMAC_KEY = "session_hmac_secret";
export const LAST_SEEN_THROTTLE_MS = 60_000;
export const LAST_SEEN_WRITES_MAX = 256;

export type DeviceRole = "admin" | "lector";

export type AuthContext = {
  role: DeviceRole;
  deviceId: string;
  isMaster: boolean;
  accountId?: string | null;
  accountName?: string | null;
};

export type PublicDevice = {
  id: string;
  name: string;
  role: DeviceRole;
  accountId: string | null;
  createdAt: string;
  lastSeenAt: string | null;
  revokedAt: string | null;
};

export type PublicAccount = {
  id: string;
  name: string;
  createdAt: string;
  revokedAt: string | null;
  activeDevices: number;
  pendingInvites: number;
};

export type PublicInvite = {
  id: string;
  accountId: string;
  createdAt: string;
  expiresAt: string;
  usedAt: string | null;
  usedDeviceId: string | null;
  revokedAt: string | null;
};

export type ActiveDeviceInfo = {
  deviceId: string;
  role: DeviceRole;
  accountId: string | null;
  accountName: string | null;
  tokenHash: string;
};

export type ResolveAuthResult =
  | { ok: true; ctx: AuthContext }
  | { ok: false; status: 401; error: string };

export type CreateDeviceResult = {
  deviceId: string;
  token: string;
  tokenHash: string;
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

export type RevokeAccountResult =
  | { ok: true; status: 200; revokedDeviceIds: string[] }
  | { ok: false; status: 404; error: string }
  | { ok: false; status: 409; error: string; code: "last_admin_protected" };

export type PurgeDeviceResult =
  | { ok: true; status: 200 }
  | { ok: false; status: 400; error: string; code: "master_protected" }
  | { ok: false; status: 404; error: string; code: "device_not_found" }
  | { ok: false; status: 409; error: string; code: "device_not_revoked" };

export type PurgeAccountResult =
  | { ok: true; status: 200; purgedDevices: number; purgedInvites: number; purgedDeviceIds: string[] }
  | { ok: false; status: 404; error: string; code: "account_not_found" }
  | {
    ok: false;
    status: 409;
    error: string;
    code: "account_not_revoked" | "account_has_active_devices" | "last_admin_protected";
  };

export type CreateInviteResult =
  | { ok: true; status: 201; invite: PublicInvite; token: string }
  | { ok: false; status: 404; error: string }
  | { ok: false; status: 409; error: string };

export type RevokeInviteResult =
  | { ok: true; status: 200 }
  | { ok: false; status: 404; error: string };

export type RedeemInviteResult =
  | {
    ok: true;
    status: 201;
    accountId: string;
    accountName: string;
    deviceId: string;
    token: string;
    tokenHash: string;
  }
  | { ok: false; status: 401; error: string; code: "invite_invalid_or_expired" }
  | { ok: false; status: 409; error: string; code: "account_device_quota" };

export type StartDeviceFlowResult =
  | {
    ok: true;
    status: 201;
    userCode: string;
    pollSecret: string;
    expiresAt: string;
    expiresInSec: number;
    intervalSec: number;
  }
  | { ok: false; status: 503; error: string; code: "device_flow_capacity" };

export type ApproveDeviceFlowResult =
  | {
    ok: true;
    status: 200;
    deviceId: string;
    deviceName: string;
    role: "lector";
    accountId: string;
  }
  | { ok: false; status: 400; error: string; code: "account_required" }
  | { ok: false; status: 401; error: string; code: "device_flow_invalid_or_expired" }
  | { ok: false; status: 409; error: string; code: "account_device_quota" };

export type PollDeviceFlowResult =
  | {
    ok: true;
    status: 200;
    state: "pending";
    expiresAt: string;
    intervalSec: number;
  }
  | {
    ok: true;
    status: 200;
    state: "approved";
    token: string;
    deviceId: string;
    deviceName: string;
    role: "lector";
    accountId: string;
  }
  | { ok: false; status: 401; error: string; code: "device_flow_invalid_or_expired" }
  | { ok: false; status: 410; error: string; code: "device_flow_expired" }
  | { ok: false; status: 429; error: string; code: "slow_down"; retryAfterSec: number };

export type AuthStore = {
  resolveBearer(authorization: string | undefined, masterToken: string): ResolveAuthResult;
  touchLastSeen(deviceId: string, nowMs: number): void;
  getHmacSecret(): Buffer;
  getSessionHmacSecret(): Buffer;
  createLectorDevice(name: string, createdAtIso: string, accountId?: string | null): CreateDeviceResult;
  listDevices(): PublicDevice[];
  revokeDevice(id: string, revokedAtIso: string, opts?: DeviceAdminMutationOptions): RevokeDeviceResult;
  purgeDevice(id: string): PurgeDeviceResult;
  updateDevice(id: string, patch: DevicePatch, opts?: DeviceAdminMutationOptions): UpdateDeviceResult;
  activeDeviceRole(deviceId: string): DeviceRole | null;
  activeDeviceInfo(deviceId: string): ActiveDeviceInfo | null;
  createAccount(name: string, createdAtIso: string): PublicAccount;
  listAccounts(): PublicAccount[];
  revokeAccount(accountId: string, revokedAtIso: string): RevokeAccountResult;
  purgeAccount(accountId: string): PurgeAccountResult;
  createInvite(accountId: string, createdAtIso: string, expiresAtIso: string): CreateInviteResult;
  listInvites(accountId: string): PublicInvite[] | null;
  revokeInvite(inviteId: string, revokedAtIso: string): RevokeInviteResult;
  redeemInvite(
    token: string,
    deviceName: string,
    nowMs: number,
    maxDevicesPerAccount: number,
  ): RedeemInviteResult;
  startDeviceFlow(deviceName: string, nowMs: number, opts?: { ttlMs?: number; maxPending?: number }): StartDeviceFlowResult;
  approveDeviceFlow(input: {
    normalizedCode: string;
    approverDeviceId: string;
    accountId: string;
    requestedDeviceName?: string | null;
    nowMs: number;
    maxDevicesPerAccount: number;
  }): ApproveDeviceFlowResult;
  pollDeviceFlow(pollSecret: string, nowMs: number, minIntervalMs?: number): PollDeviceFlowResult;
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

function ensureColumn(db: DatabaseSync, table: string, column: string, ddl: string): void {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (!columns.some((col) => col.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl};`);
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
      CREATE TABLE IF NOT EXISTS accounts (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        created_at TEXT NOT NULL,
        revoked_at TEXT
      );
      CREATE TABLE IF NOT EXISTS devices (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        role TEXT NOT NULL CHECK(role IN ('admin','lector')),
        token_hash TEXT NOT NULL UNIQUE,
        account_id TEXT REFERENCES accounts(id),
        created_at TEXT NOT NULL,
        last_seen_at TEXT,
        revoked_at TEXT
      );
      CREATE TABLE IF NOT EXISTS invites (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES accounts(id),
        token_hash TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        used_at TEXT,
        used_device_id TEXT REFERENCES devices(id),
        revoked_at TEXT
      );
      CREATE TABLE IF NOT EXISTS device_flow_requests (
        id TEXT PRIMARY KEY,
        user_code_hash TEXT NOT NULL UNIQUE,
        poll_secret_hash TEXT NOT NULL UNIQUE,
        device_name TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('pending','approved','consumed','expired')),
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        last_polled_at TEXT,
        approved_at TEXT,
        approved_by_device_id TEXT,
        issued_device_id TEXT REFERENCES devices(id),
        issued_token_enc TEXT,
        consumed_at TEXT
      );
      CREATE TABLE IF NOT EXISTS meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);

    ensureColumn(db, "devices", "account_id", "account_id TEXT REFERENCES accounts(id)");
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_devices_account_id ON devices(account_id);
      CREATE INDEX IF NOT EXISTS idx_invites_account_id ON invites(account_id);
      CREATE INDEX IF NOT EXISTS idx_device_flow_expires ON device_flow_requests(expires_at);
    `);

    const secretBytes = randomBytes(32).toString("base64url");
    db.prepare("INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)").run(META_HMAC_KEY, secretBytes);
    const sessionSecretBytes = randomBytes(32).toString("base64url");
    db.prepare("INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)").run(
      META_SESSION_HMAC_KEY,
      sessionSecretBytes,
    );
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

  function deriveDeviceFlowEncKey(): Buffer {
    const row = db
      .prepare("SELECT value FROM meta WHERE key = ? LIMIT 1")
      .get(META_SESSION_HMAC_KEY) as { value: string } | undefined;
    if (!row?.value) throw new Error("Secreto de sesión no inicializado.");
    return createHash("sha256")
      .update("bootleague-device-flow-token-v1:")
      .update(Buffer.from(row.value, "base64url"))
      .digest();
  }

  function encryptDeviceFlowToken(requestId: string, token: string): string {
    const key = deriveDeviceFlowEncKey();
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(Buffer.from(requestId, "utf8"));
    const ct = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `v1:${iv.toString("base64url")}:${tag.toString("base64url")}:${ct.toString("base64url")}`;
  }

  function decryptDeviceFlowToken(requestId: string, encoded: string): string | null {
    const parts = encoded.split(":");
    if (parts.length !== 4 || parts[0] !== "v1") return null;
    try {
      const key = deriveDeviceFlowEncKey();
      const iv = Buffer.from(parts[1]!, "base64url");
      const tag = Buffer.from(parts[2]!, "base64url");
      const ct = Buffer.from(parts[3]!, "base64url");
      const decipher = createDecipheriv("aes-256-gcm", key, iv);
      decipher.setAAD(Buffer.from(requestId, "utf8"));
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(ct), decipher.final()]).toString("utf8");
    } catch {
      return null;
    }
  }

  function readPublicDevice(id: string): PublicDevice | undefined {
    const row = db
      .prepare(
        "SELECT id, name, role, account_id, created_at, last_seen_at, revoked_at FROM devices WHERE id = ? LIMIT 1",
      )
      .get(id) as {
      id: string;
      name: string;
      role: DeviceRole;
      account_id: string | null;
      created_at: string;
      last_seen_at: string | null;
      revoked_at: string | null;
    } | undefined;
    if (!row) return undefined;
    return {
      id: row.id,
      name: row.name,
      role: row.role,
      accountId: row.account_id,
      createdAt: row.created_at,
      lastSeenAt: row.last_seen_at,
      revokedAt: row.revoked_at,
    };
  }

  function countActiveAdmins(): number {
    const row = db
      .prepare(
        "SELECT COUNT(*) AS n FROM devices d LEFT JOIN accounts a ON a.id = d.account_id WHERE d.role = 'admin' AND d.revoked_at IS NULL AND (a.id IS NULL OR a.revoked_at IS NULL)",
      )
      .get() as { n: number };
    return row.n;
  }

  function countActiveAdminsOutsideAccount(accountId: string): number {
    const row = db
      .prepare(
        `SELECT COUNT(*) AS n
         FROM devices d
         LEFT JOIN accounts a ON a.id = d.account_id
         WHERE d.role = 'admin'
           AND d.revoked_at IS NULL
           AND (d.account_id IS NULL OR d.account_id != ?)
           AND (a.id IS NULL OR a.revoked_at IS NULL)`,
      )
      .get(accountId) as { n: number };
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
          ctx: { role: "admin", deviceId: "master", isMaster: true, accountId: null, accountName: null },
        };
      }
      const tokenHash = hashToken(presented);
      const row = db
        .prepare(
          `SELECT d.id, d.role, d.account_id, d.revoked_at, a.name AS account_name, a.revoked_at AS account_revoked_at
           FROM devices d
           LEFT JOIN accounts a ON a.id = d.account_id
           WHERE d.token_hash = ? LIMIT 1`,
        )
        .get(tokenHash) as {
        id: string;
        role: DeviceRole;
        account_id: string | null;
        revoked_at: string | null;
        account_name: string | null;
        account_revoked_at: string | null;
      } | undefined;
      if (!row || row.revoked_at || row.account_revoked_at) {
        return { ok: false, status: 401, error: "No autorizado." };
      }
      return {
        ok: true,
        ctx: {
          role: row.role,
          deviceId: row.id,
          isMaster: false,
          accountId: row.account_id,
          accountName: row.account_name,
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

    getSessionHmacSecret() {
      const row = db
        .prepare("SELECT value FROM meta WHERE key = ? LIMIT 1")
        .get(META_SESSION_HMAC_KEY) as { value: string } | undefined;
      if (!row?.value) throw new Error("Secreto de sesión no inicializado.");
      return Buffer.from(row.value, "base64url");
    },

    createLectorDevice(name, createdAtIso, accountId = null) {
      const token = randomBytes(32).toString("base64url");
      const deviceId = randomUUID();
      const tokenHash = hashToken(token);
      db.prepare(
        "INSERT INTO devices (id, name, role, token_hash, account_id, created_at) VALUES (?, ?, 'lector', ?, ?, ?)",
      ).run(deviceId, name, tokenHash, accountId ?? null, createdAtIso);
      return { deviceId, token, tokenHash };
    },

    listDevices() {
      const rows = db
        .prepare(
          "SELECT id, name, role, account_id, created_at, last_seen_at, revoked_at FROM devices ORDER BY created_at ASC",
        )
        .all() as Array<{
        id: string;
        name: string;
        role: DeviceRole;
        account_id: string | null;
        created_at: string;
        last_seen_at: string | null;
        revoked_at: string | null;
      }>;
      return rows.map((row) => ({
        id: row.id,
        name: row.name,
        role: row.role,
        accountId: row.account_id,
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
        db.prepare(
          `UPDATE device_flow_requests
           SET status = 'consumed', issued_token_enc = NULL, consumed_at = COALESCE(consumed_at, ?)
           WHERE issued_device_id = ?`,
        ).run(revokedAtIso, id);
        lastSeenWrites.delete(id);
        db.exec("COMMIT");
        return { ok: true, status: 200 };
      } catch {
        db.exec("ROLLBACK");
        throw new Error("No se ha podido revocar el dispositivo.");
      }
    },

    purgeDevice(id) {
      if (id === "master") {
        return {
          ok: false,
          status: 400,
          error: "No se puede eliminar el dispositivo maestro.",
          code: "master_protected",
        };
      }
      db.exec("BEGIN IMMEDIATE");
      try {
        const current = db
          .prepare("SELECT id, revoked_at FROM devices WHERE id = ? LIMIT 1")
          .get(id) as { id: string; revoked_at: string | null } | undefined;
        if (!current) {
          db.exec("ROLLBACK");
          return {
            ok: false,
            status: 404,
            error: "No existe ese dispositivo.",
            code: "device_not_found",
          };
        }
        if (!current.revoked_at) {
          db.exec("ROLLBACK");
          return {
            ok: false,
            status: 409,
            error: "Revoca el dispositivo antes de eliminarlo definitivamente.",
            code: "device_not_revoked",
          };
        }
        db.prepare(
          "DELETE FROM device_flow_requests WHERE issued_device_id = ? OR approved_by_device_id = ?",
        ).run(id, id);
        db.prepare("DELETE FROM invites WHERE used_device_id = ?").run(id);
        db.prepare("DELETE FROM devices WHERE id = ?").run(id);
        lastSeenWrites.delete(id);
        db.exec("COMMIT");
        return { ok: true, status: 200 };
      } catch {
        try {
          db.exec("ROLLBACK");
        } catch {
          // La transacción ya fue revertida por SQLite.
        }
        throw new Error("No se ha podido eliminar definitivamente el dispositivo.");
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
      const info = store.activeDeviceInfo(deviceId);
      return info?.role ?? null;
    },

    activeDeviceInfo(deviceId) {
      if (deviceId === "master") return null;
      const row = db
        .prepare(
          `SELECT d.id, d.role, d.account_id, d.token_hash, d.revoked_at,
                  a.name AS account_name, a.revoked_at AS account_revoked_at
           FROM devices d
           LEFT JOIN accounts a ON a.id = d.account_id
           WHERE d.id = ? LIMIT 1`,
        )
        .get(deviceId) as {
        id: string;
        role: DeviceRole;
        account_id: string | null;
        token_hash: string;
        revoked_at: string | null;
        account_name: string | null;
        account_revoked_at: string | null;
      } | undefined;
      if (!row || row.revoked_at || row.account_revoked_at) return null;
      return {
        deviceId: row.id,
        role: row.role,
        accountId: row.account_id,
        accountName: row.account_name,
        tokenHash: row.token_hash,
      };
    },

    createAccount(name, createdAtIso) {
      const id = randomUUID();
      db.prepare("INSERT INTO accounts (id, name, created_at) VALUES (?, ?, ?)").run(id, name, createdAtIso);
      return {
        id,
        name,
        createdAt: createdAtIso,
        revokedAt: null,
        activeDevices: 0,
        pendingInvites: 0,
      };
    },

    listAccounts() {
      const nowIso = new Date(opts.clock.now()).toISOString();
      const rows = db
        .prepare(
          `SELECT a.id, a.name, a.created_at, a.revoked_at,
                  (SELECT COUNT(*) FROM devices d WHERE d.account_id = a.id AND d.revoked_at IS NULL) AS active_devices,
                  (SELECT COUNT(*) FROM invites i WHERE i.account_id = a.id AND i.used_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > ?) AS pending_invites
           FROM accounts a
           ORDER BY a.created_at ASC`,
        )
        .all(nowIso) as Array<{
        id: string;
        name: string;
        created_at: string;
        revoked_at: string | null;
        active_devices: number;
        pending_invites: number;
      }>;
      return rows.map((row) => ({
        id: row.id,
        name: row.name,
        createdAt: row.created_at,
        revokedAt: row.revoked_at,
        activeDevices: row.active_devices,
        pendingInvites: row.pending_invites,
      }));
    },

    revokeAccount(accountId, revokedAtIso) {
      db.exec("BEGIN IMMEDIATE");
      try {
        const account = db
          .prepare("SELECT id, revoked_at FROM accounts WHERE id = ? LIMIT 1")
          .get(accountId) as { id: string; revoked_at: string | null } | undefined;
        if (!account) {
          db.exec("ROLLBACK");
          return { ok: false, status: 404, error: "No existe esa cuenta." };
        }
        const accountActiveAdmins = (db
          .prepare("SELECT COUNT(*) AS n FROM devices WHERE account_id = ? AND role = 'admin' AND revoked_at IS NULL")
          .get(accountId) as { n: number }).n;
        if (accountActiveAdmins > 0 && countActiveAdminsOutsideAccount(accountId) === 0) {
          db.exec("ROLLBACK");
          return {
            ok: false,
            status: 409,
            error: "No se puede revocar la cuenta porque contiene al último administrador registrado.",
            code: "last_admin_protected",
          };
        }
        const devices = db
          .prepare("SELECT id FROM devices WHERE account_id = ?")
          .all(accountId) as Array<{ id: string }>;
        const deviceIds = devices.map((d) => d.id);

        db.prepare("UPDATE accounts SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ?")
          .run(revokedAtIso, accountId);
        db.prepare("UPDATE invites SET revoked_at = COALESCE(revoked_at, ?) WHERE account_id = ? AND used_at IS NULL")
          .run(revokedAtIso, accountId);
        db.prepare("UPDATE devices SET revoked_at = COALESCE(revoked_at, ?) WHERE account_id = ?")
          .run(revokedAtIso, accountId);
        db.prepare(
          `UPDATE device_flow_requests
           SET status = 'consumed', issued_token_enc = NULL, consumed_at = COALESCE(consumed_at, ?)
           WHERE issued_device_id IN (SELECT id FROM devices WHERE account_id = ?)`,
        ).run(revokedAtIso, accountId);

        for (const deviceId of deviceIds) {
          lastSeenWrites.delete(deviceId);
        }
        db.exec("COMMIT");
        return { ok: true, status: 200, revokedDeviceIds: deviceIds };
      } catch {
        db.exec("ROLLBACK");
        throw new Error("No se ha podido revocar la cuenta.");
      }
    },

    purgeAccount(accountId) {
      db.exec("BEGIN IMMEDIATE");
      try {
        const account = db
          .prepare("SELECT id, revoked_at FROM accounts WHERE id = ? LIMIT 1")
          .get(accountId) as { id: string; revoked_at: string | null } | undefined;
        if (!account) {
          db.exec("ROLLBACK");
          return {
            ok: false,
            status: 404,
            error: "No existe esa cuenta.",
            code: "account_not_found",
          };
        }
        if (!account.revoked_at) {
          db.exec("ROLLBACK");
          return {
            ok: false,
            status: 409,
            error: "Revoca la cuenta antes de eliminarla definitivamente.",
            code: "account_not_revoked",
          };
        }
        const activeRow = db
          .prepare("SELECT COUNT(*) AS n FROM devices WHERE account_id = ? AND revoked_at IS NULL")
          .get(accountId) as { n: number };
        if (activeRow.n > 0) {
          db.exec("ROLLBACK");
          return {
            ok: false,
            status: 409,
            error: "La cuenta todavía tiene dispositivos activos.",
            code: "account_has_active_devices",
          };
        }
        const accountAdmins = (db
          .prepare("SELECT COUNT(*) AS n FROM devices WHERE account_id = ? AND role = 'admin'")
          .get(accountId) as { n: number }).n;
        if (accountAdmins > 0 && countActiveAdminsOutsideAccount(accountId) === 0) {
          db.exec("ROLLBACK");
          return {
            ok: false,
            status: 409,
            error: "No se puede eliminar la cuenta porque contiene al último administrador registrado.",
            code: "last_admin_protected",
          };
        }
        const devices = db
          .prepare("SELECT id FROM devices WHERE account_id = ?")
          .all(accountId) as Array<{ id: string }>;
        const deviceIds = devices.map((d) => d.id);

        db.prepare(
          `DELETE FROM device_flow_requests
           WHERE issued_device_id IN (SELECT id FROM devices WHERE account_id = ?)
              OR approved_by_device_id IN (SELECT id FROM devices WHERE account_id = ?)`,
        ).run(accountId, accountId);
        const invRes = db.prepare(
          `DELETE FROM invites
           WHERE account_id = ?
              OR used_device_id IN (SELECT id FROM devices WHERE account_id = ?)`,
        ).run(accountId, accountId);
        const devRes = db.prepare("DELETE FROM devices WHERE account_id = ?").run(accountId);
        db.prepare("DELETE FROM accounts WHERE id = ?").run(accountId);

        for (const deviceId of deviceIds) {
          lastSeenWrites.delete(deviceId);
        }
        db.exec("COMMIT");
        return {
          ok: true,
          status: 200,
          purgedDevices: Number(devRes.changes),
          purgedInvites: Number(invRes.changes),
          purgedDeviceIds: deviceIds,
        };
      } catch {
        try {
          db.exec("ROLLBACK");
        } catch {
          // La transacción ya fue revertida por SQLite.
        }
        throw new Error("No se ha podido eliminar definitivamente la cuenta.");
      }
    },

    createInvite(accountId, createdAtIso, expiresAtIso) {
      db.exec("BEGIN IMMEDIATE");
      try {
        const account = db
          .prepare("SELECT id, revoked_at FROM accounts WHERE id = ? LIMIT 1")
          .get(accountId) as { id: string; revoked_at: string | null } | undefined;
        if (!account) {
          db.exec("ROLLBACK");
          return { ok: false, status: 404, error: "No existe esa cuenta." };
        }
        if (account.revoked_at) {
          db.exec("ROLLBACK");
          return { ok: false, status: 409, error: "La cuenta está revocada." };
        }
        const id = randomUUID();
        const token = randomBytes(32).toString("base64url");
        const tokenHash = hashToken(token);
        db.prepare(
          "INSERT INTO invites (id, account_id, token_hash, created_at, expires_at) VALUES (?, ?, ?, ?, ?)",
        ).run(id, accountId, tokenHash, createdAtIso, expiresAtIso);
        db.exec("COMMIT");
        return {
          ok: true,
          status: 201,
          invite: {
            id,
            accountId,
            createdAt: createdAtIso,
            expiresAt: expiresAtIso,
            usedAt: null,
            usedDeviceId: null,
            revokedAt: null,
          },
          token,
        };
      } catch {
        db.exec("ROLLBACK");
        throw new Error("No se ha podido crear la invitación.");
      }
    },

    listInvites(accountId) {
      const account = db
        .prepare("SELECT id FROM accounts WHERE id = ? LIMIT 1")
        .get(accountId) as { id: string } | undefined;
      if (!account) return null;
      const rows = db
        .prepare(
          "SELECT id, account_id, created_at, expires_at, used_at, used_device_id, revoked_at FROM invites WHERE account_id = ? ORDER BY created_at DESC",
        )
        .all(accountId) as Array<{
        id: string;
        account_id: string;
        created_at: string;
        expires_at: string;
        used_at: string | null;
        used_device_id: string | null;
        revoked_at: string | null;
      }>;
      return rows.map((row) => ({
        id: row.id,
        accountId: row.account_id,
        createdAt: row.created_at,
        expiresAt: row.expires_at,
        usedAt: row.used_at,
        usedDeviceId: row.used_device_id,
        revokedAt: row.revoked_at,
      }));
    },

    revokeInvite(inviteId, revokedAtIso) {
      db.exec("BEGIN IMMEDIATE");
      try {
        const current = db
          .prepare("SELECT id, revoked_at FROM invites WHERE id = ? LIMIT 1")
          .get(inviteId) as { id: string; revoked_at: string | null } | undefined;
        if (!current) {
          db.exec("ROLLBACK");
          return { ok: false, status: 404, error: "No existe esa invitación." };
        }
        db.prepare("UPDATE invites SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ?")
          .run(revokedAtIso, inviteId);
        db.exec("COMMIT");
        return { ok: true, status: 200 };
      } catch {
        db.exec("ROLLBACK");
        throw new Error("No se ha podido revocar la invitación.");
      }
    },

    redeemInvite(token, deviceName, nowMs, maxDevicesPerAccount) {
      const invalid: RedeemInviteResult = {
        ok: false,
        status: 401,
        error: "La invitación no es válida, ya se ha usado o ha caducado.",
        code: "invite_invalid_or_expired",
      };
      const cleanToken = token.trim();
      if (!cleanToken) return invalid;

      const inviteHash = hashToken(cleanToken);
      const nowIso = new Date(nowMs).toISOString();

      db.exec("BEGIN IMMEDIATE");
      try {
        const row = db
          .prepare(
            `SELECT i.id, i.account_id, i.expires_at, i.used_at, i.revoked_at,
                    a.name AS account_name, a.revoked_at AS account_revoked_at
             FROM invites i
             JOIN accounts a ON a.id = i.account_id
             WHERE i.token_hash = ? LIMIT 1`,
          )
          .get(inviteHash) as {
          id: string;
          account_id: string;
          expires_at: string;
          used_at: string | null;
          revoked_at: string | null;
          account_name: string;
          account_revoked_at: string | null;
        } | undefined;

        if (!row || row.used_at || row.revoked_at || row.account_revoked_at) {
          db.exec("ROLLBACK");
          return invalid;
        }
        const expiresMs = Date.parse(row.expires_at);
        if (!Number.isFinite(expiresMs) || expiresMs <= nowMs) {
          db.exec("ROLLBACK");
          return invalid;
        }

        const countRow = db
          .prepare("SELECT COUNT(*) AS n FROM devices WHERE account_id = ? AND revoked_at IS NULL")
          .get(row.account_id) as { n: number };
        if (countRow.n >= maxDevicesPerAccount) {
          db.exec("ROLLBACK");
          return {
            ok: false,
            status: 409,
            error: "Esta cuenta ya ha alcanzado el límite de dispositivos.",
            code: "account_device_quota",
          };
        }

        const deviceToken = randomBytes(32).toString("base64url");
        const deviceId = randomUUID();
        const deviceTokenHash = hashToken(deviceToken);
        db.prepare(
          "INSERT INTO devices (id, name, role, token_hash, account_id, created_at) VALUES (?, ?, 'lector', ?, ?, ?)",
        ).run(deviceId, deviceName, deviceTokenHash, row.account_id, nowIso);

        const updated = db
          .prepare("UPDATE invites SET used_at = ?, used_device_id = ? WHERE id = ? AND used_at IS NULL")
          .run(nowIso, deviceId, row.id);
        if (Number(updated.changes) !== 1) {
          db.exec("ROLLBACK");
          return invalid;
        }

        db.exec("COMMIT");
        return {
          ok: true,
          status: 201,
          accountId: row.account_id,
          accountName: row.account_name,
          deviceId,
          token: deviceToken,
          tokenHash: deviceTokenHash,
        };
      } catch {
        db.exec("ROLLBACK");
        throw new Error("No se ha podido canjear la invitación.");
      }
    },

    startDeviceFlow(deviceName, nowMs, flowOpts) {
      const ttlMs = flowOpts?.ttlMs ?? DEVICE_FLOW_TTL_MS;
      const maxPending = flowOpts?.maxPending ?? 500;
      const nowIso = new Date(nowMs).toISOString();
      const expiresAtIso = new Date(nowMs + ttlMs).toISOString();
      const pruneBeforeIso = new Date(nowMs - 3_600_000).toISOString();

      db.exec("BEGIN IMMEDIATE");
      try {
        db.prepare(
          "UPDATE device_flow_requests SET status = 'expired', issued_token_enc = NULL WHERE status IN ('pending','approved') AND expires_at <= ?",
        ).run(nowIso);
        db.prepare(
          "DELETE FROM device_flow_requests WHERE expires_at < ? OR (status IN ('consumed','expired') AND created_at < ?)",
        ).run(pruneBeforeIso, pruneBeforeIso);

        const activeCount = db
          .prepare(
            "SELECT COUNT(*) AS n FROM device_flow_requests WHERE status IN ('pending','approved') AND expires_at > ?",
          )
          .get(nowIso) as { n: number };
        if (activeCount.n >= maxPending) {
          db.exec("ROLLBACK");
          return {
            ok: false,
            status: 503,
            error: "Hay demasiadas vinculaciones de TV en curso. Inténtalo de nuevo en unos minutos.",
            code: "device_flow_capacity",
          };
        }

        const id = randomUUID();
        const pollSecret = randomBytes(32).toString("base64url");
        const pollSecretHash = hashToken(pollSecret);

        let formattedCode = "";
        let inserted = false;
        for (let attempt = 0; attempt < 5; attempt += 1) {
          const generated = generateDeviceUserCode();
          const userCodeHash = hashToken(generated.normalized);
          const collision = db
            .prepare("SELECT 1 FROM device_flow_requests WHERE user_code_hash = ? LIMIT 1")
            .get(userCodeHash);
          if (collision) continue;
          db.prepare(
            `INSERT INTO device_flow_requests
              (id, user_code_hash, poll_secret_hash, device_name, status, created_at, expires_at)
             VALUES (?, ?, ?, ?, 'pending', ?, ?)`,
          ).run(id, userCodeHash, pollSecretHash, deviceName, nowIso, expiresAtIso);
          formattedCode = generated.formatted;
          inserted = true;
          break;
        }
        if (!inserted) {
          db.exec("ROLLBACK");
          throw new Error("No se ha podido generar un código único.");
        }

        db.exec("COMMIT");
        return {
          ok: true,
          status: 201,
          userCode: formattedCode,
          pollSecret,
          expiresAt: expiresAtIso,
          expiresInSec: Math.round(ttlMs / 1_000),
          intervalSec: DEVICE_FLOW_POLL_INTERVAL_SEC,
        };
      } catch {
        db.exec("ROLLBACK");
        throw new Error("No se ha podido iniciar la vinculación de TV.");
      }
    },

    approveDeviceFlow(input) {
      const cleanAccountId = typeof input.accountId === "string" ? input.accountId.trim() : "";
      if (!cleanAccountId) {
        return {
          ok: false,
          status: 400,
          error: "Debes indicar una cuenta familiar activa para vincular la TV.",
          code: "account_required",
        };
      }
      const invalid: ApproveDeviceFlowResult = {
        ok: false,
        status: 401,
        error: "El código no es válido o ha caducado.",
        code: "device_flow_invalid_or_expired",
      };
      const codeHash = hashToken(input.normalizedCode);
      const nowIso = new Date(input.nowMs).toISOString();

      db.exec("BEGIN IMMEDIATE");
      try {
        const accountRow = db
          .prepare("SELECT revoked_at FROM accounts WHERE id = ? LIMIT 1")
          .get(cleanAccountId) as { revoked_at: string | null } | undefined;
        if (!accountRow || accountRow.revoked_at) {
          db.exec("ROLLBACK");
          return {
            ok: false,
            status: 400,
            error: "La cuenta familiar indicada no existe o está revocada.",
            code: "account_required",
          };
        }

        const row = db
          .prepare(
            `SELECT id, device_name, status, expires_at
             FROM device_flow_requests
             WHERE user_code_hash = ? LIMIT 1`,
          )
          .get(codeHash) as {
          id: string;
          device_name: string;
          status: string;
          expires_at: string;
        } | undefined;

        if (!row || row.status !== "pending") {
          db.exec("ROLLBACK");
          return invalid;
        }
        const expiresMs = Date.parse(row.expires_at);
        if (!Number.isFinite(expiresMs) || expiresMs <= input.nowMs) {
          db.prepare("UPDATE device_flow_requests SET status = 'expired', issued_token_enc = NULL WHERE id = ?")
            .run(row.id);
          db.exec("COMMIT");
          return invalid;
        }

        const countRow = db
          .prepare("SELECT COUNT(*) AS n FROM devices WHERE account_id = ? AND revoked_at IS NULL")
          .get(cleanAccountId) as { n: number };
        if (countRow.n >= input.maxDevicesPerAccount) {
          db.exec("ROLLBACK");
          return {
            ok: false,
            status: 409,
            error: "Esta cuenta ya ha alcanzado el límite de dispositivos.",
            code: "account_device_quota",
          };
        }

        const finalDeviceName = input.requestedDeviceName?.trim()
          ? sanitizeDeviceName(input.requestedDeviceName)
          : row.device_name;
        const deviceToken = randomBytes(32).toString("base64url");
        const deviceId = randomUUID();
        const deviceTokenHash = hashToken(deviceToken);

        db.prepare(
          "INSERT INTO devices (id, name, role, token_hash, account_id, created_at) VALUES (?, ?, 'lector', ?, ?, ?)",
        ).run(deviceId, finalDeviceName, deviceTokenHash, cleanAccountId, nowIso);

        const encryptedToken = encryptDeviceFlowToken(row.id, deviceToken);
        const updated = db
          .prepare(
            `UPDATE device_flow_requests
             SET status = 'approved',
                 device_name = ?,
                 approved_at = ?,
                 approved_by_device_id = ?,
                 issued_device_id = ?,
                 issued_token_enc = ?
             WHERE id = ? AND status = 'pending'`,
          )
          .run(finalDeviceName, nowIso, input.approverDeviceId, deviceId, encryptedToken, row.id);
        if (Number(updated.changes) !== 1) {
          db.exec("ROLLBACK");
          return invalid;
        }

        db.exec("COMMIT");
        return {
          ok: true,
          status: 200,
          deviceId,
          deviceName: finalDeviceName,
          role: "lector",
          accountId: cleanAccountId,
        };
      } catch {
        db.exec("ROLLBACK");
        throw new Error("No se ha podido aprobar la vinculación de TV.");
      }
    },

    pollDeviceFlow(pollSecret, nowMs, minIntervalMs = DEVICE_FLOW_MIN_POLL_INTERVAL_MS) {
      const invalid: PollDeviceFlowResult = {
        ok: false,
        status: 401,
        error: "La solicitud de vinculación no es válida o ya se ha completado.",
        code: "device_flow_invalid_or_expired",
      };
      const cleanSecret = pollSecret.trim();
      if (!cleanSecret) return invalid;
      const secretHash = hashToken(cleanSecret);
      const nowIso = new Date(nowMs).toISOString();

      db.exec("BEGIN IMMEDIATE");
      try {
        const row = db
          .prepare(
            `SELECT id, device_name, status, expires_at, last_polled_at, issued_device_id, issued_token_enc
             FROM device_flow_requests
             WHERE poll_secret_hash = ? LIMIT 1`,
          )
          .get(secretHash) as {
          id: string;
          device_name: string;
          status: string;
          expires_at: string;
          last_polled_at: string | null;
          issued_device_id: string | null;
          issued_token_enc: string | null;
        } | undefined;

        if (!row || row.status === "consumed") {
          db.exec("ROLLBACK");
          return invalid;
        }

        const expiresMs = Date.parse(row.expires_at);
        if (row.status === "expired" || !Number.isFinite(expiresMs) || expiresMs <= nowMs) {
          db.prepare("UPDATE device_flow_requests SET status = 'expired', issued_token_enc = NULL WHERE id = ?")
            .run(row.id);
          db.exec("COMMIT");
          return {
            ok: false,
            status: 410,
            error: "El código de vinculación ha caducado. Genera uno nuevo.",
            code: "device_flow_expired",
          };
        }

        if (row.status === "pending") {
          if (row.last_polled_at) {
            const lastMs = Date.parse(row.last_polled_at);
            if (Number.isFinite(lastMs) && nowMs - lastMs < minIntervalMs) {
              db.prepare("UPDATE device_flow_requests SET last_polled_at = ? WHERE id = ?").run(nowIso, row.id);
              db.exec("COMMIT");
              return {
                ok: false,
                status: 429,
                error: "Espera unos segundos antes de volver a comprobar.",
                code: "slow_down",
                retryAfterSec: DEVICE_FLOW_POLL_INTERVAL_SEC,
              };
            }
          }
          db.prepare("UPDATE device_flow_requests SET last_polled_at = ? WHERE id = ?").run(nowIso, row.id);
          db.exec("COMMIT");
          return {
            ok: true,
            status: 200,
            state: "pending",
            expiresAt: row.expires_at,
            intervalSec: DEVICE_FLOW_POLL_INTERVAL_SEC,
          };
        }

        if (row.status === "approved" && row.issued_device_id && row.issued_token_enc) {
          const active = store.activeDeviceInfo(row.issued_device_id);
          if (!active || !active.accountId) {
            db.prepare(
              "UPDATE device_flow_requests SET status = 'consumed', issued_token_enc = NULL, consumed_at = ? WHERE id = ?",
            ).run(nowIso, row.id);
            db.exec("COMMIT");
            return invalid;
          }
          const plainToken = decryptDeviceFlowToken(row.id, row.issued_token_enc);
          db.prepare(
            "UPDATE device_flow_requests SET status = 'consumed', issued_token_enc = NULL, consumed_at = ? WHERE id = ?",
          ).run(nowIso, row.id);
          if (!plainToken) {
            db.exec("COMMIT");
            return invalid;
          }
          db.exec("COMMIT");
          return {
            ok: true,
            status: 200,
            state: "approved",
            token: plainToken,
            deviceId: active.deviceId,
            deviceName: row.device_name,
            role: "lector",
            accountId: active.accountId,
          };
        }

        db.exec("ROLLBACK");
        return invalid;
      } catch {
        db.exec("ROLLBACK");
        throw new Error("No se ha podido consultar el estado de vinculación.");
      }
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

/** Nombre de dispositivo seguro para emparejamiento o invitación. */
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

/** Nombre válido para dispositivos y cuentas: recortado, sin controles ni ancho cero y de 1 a 80 caracteres. */
export function normalizeDeviceName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  if (hasControlOrZeroWidth(raw)) return null;
  const trimmed = raw.trim().replace(/\s+/g, " ");
  if (!trimmed || trimmed.length > DEVICE_NAME_MAX) return null;
  return trimmed;
}

export function normalizeAccountName(raw: unknown): string | null {
  return normalizeDeviceName(raw);
}

