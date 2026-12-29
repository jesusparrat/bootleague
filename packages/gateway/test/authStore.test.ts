import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import { Worker } from "node:worker_threads";
import {
  createAuthStore,
  LAST_SEEN_THROTTLE_MS,
  LAST_SEEN_WRITES_MAX,
  lastSeenWritesSizeForTest,
  normalizeDeviceName,
  sanitizeDeviceName,
} from "../src/authStore.ts";
import { manualClock } from "../src/clock.ts";

describe("sanitizeDeviceName", () => {
  it("elimina controles ASCII y usa Dispositivo si el resultado queda vacío", () => {
    assert.equal(sanitizeDeviceName("Sal\u0001ón"), "Salón");
    assert.equal(sanitizeDeviceName("\u0000\u001f\u007f"), "Dispositivo");
    assert.equal(sanitizeDeviceName("  \n\t  "), "Dispositivo");
  });

  it("convierte saltos de línea y tabuladores en espacios antes de recortar", () => {
    assert.equal(sanitizeDeviceName("a\nb"), "a b");
    assert.equal(sanitizeDeviceName("a\r\nb"), "a b");
    assert.equal(sanitizeDeviceName("Sala\tTV"), "Sala TV");
    assert.equal(sanitizeDeviceName("Televisión de Jesús"), "Televisión de Jesús");
    assert.equal(sanitizeDeviceName("a\u200bb"), "ab");
  });
});

describe("normalizeDeviceName", () => {
  it("acepta nombres recortados de 1 a 80 caracteres y rechaza vacíos o largos", () => {
    assert.equal(normalizeDeviceName("  Salón  "), "Salón");
    assert.equal(normalizeDeviceName("a".repeat(80)), "a".repeat(80));
    assert.equal(normalizeDeviceName(""), null);
    assert.equal(normalizeDeviceName("   "), null);
    assert.equal(normalizeDeviceName("a".repeat(81)), null);
    assert.equal(normalizeDeviceName(12), null);
  });
});

describe("lastSeenWrites", () => {
  it("poda entradas antiguas, revocadas y mantiene el mapa acotado", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "bootleague-auth-"));
    const dbPath = path.join(dir, "auth.db");
    const clock = manualClock(LAST_SEEN_THROTTLE_MS);
    const store = createAuthStore({ dbPath, clock });
    try {
      const created = store.createLectorDevice("Uno", new Date(clock.now()).toISOString());
      const extra = store.createLectorDevice("Dos", new Date(clock.now()).toISOString());
      store.touchLastSeen(created.deviceId, clock.now());
      store.touchLastSeen(extra.deviceId, clock.now());
      assert.equal(lastSeenWritesSizeForTest(store), 2);

      assert.equal(store.revokeDevice(extra.deviceId, new Date(clock.now()).toISOString()).ok, true);
      assert.equal(lastSeenWritesSizeForTest(store), 1);

      await clock.advance(LAST_SEEN_THROTTLE_MS + 1);
      store.touchLastSeen(created.deviceId, clock.now());
      assert.equal(lastSeenWritesSizeForTest(store), 1);

      for (let i = 0; i < LAST_SEEN_WRITES_MAX + 40; i += 1) {
        const row = store.createLectorDevice(`D${i}`, new Date(clock.now()).toISOString());
        store.touchLastSeen(row.deviceId, clock.now());
      }
      assert.ok(
        lastSeenWritesSizeForTest(store) <= LAST_SEEN_WRITES_MAX,
        "el mapa no debería superar el tope tras poda",
      );
    } finally {
      store.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("updateDevice", () => {
  it("actualiza name y role, persiste en SQLite y no expone el hash", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "bootleague-auth-"));
    const dbPath = path.join(dir, "auth.db");
    const clock = manualClock(1_000_000);
    const store = createAuthStore({ dbPath, clock });
    try {
      const created = store.createLectorDevice("Salón", new Date(clock.now()).toISOString());
      const renamed = store.updateDevice(created.deviceId, { name: "Cocina" });
      assert.equal(renamed.ok, true);
      if (!renamed.ok) return;
      assert.equal(renamed.device.name, "Cocina");
      assert.equal(renamed.device.role, "lector");
      assert.equal("token_hash" in renamed.device, false);
      assert.equal("tokenHash" in renamed.device, false);

      const promoted = store.updateDevice(created.deviceId, { role: "admin" });
      assert.equal(promoted.ok, true);
      if (!promoted.ok) return;
      assert.equal(promoted.device.role, "admin");

      const listed = store.listDevices();
      assert.equal(listed[0]?.name, "Cocina");
      assert.equal(listed[0]?.role, "admin");

      const db = new DatabaseSync(dbPath, { readOnly: true });
      try {
        const row = db.prepare("SELECT name, role, token_hash FROM devices WHERE id = ?").get(created.deviceId) as {
          name: string;
          role: string;
          token_hash: string;
        };
        assert.equal(row.name, "Cocina");
        assert.equal(row.role, "admin");
        assert.equal(JSON.stringify(promoted.device).includes(row.token_hash), false);
        assert.equal(JSON.stringify(promoted.device).includes(created.token), false);
      } finally {
        db.close();
      }
    } finally {
      store.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("rechaza maestro, inexistente, revocado y el último admin", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "bootleague-auth-"));
    const dbPath = path.join(dir, "auth.db");
    const clock = manualClock(1_000_000);
    const store = createAuthStore({ dbPath, clock });
    try {
      const master = store.updateDevice("master", { name: "X" });
      assert.deepEqual(master, {
        ok: false,
        status: 400,
        error: "No se puede editar el dispositivo maestro.",
      });

      const missing = store.updateDevice("11111111-1111-4111-8111-111111111111", { name: "X" });
      assert.equal(missing.ok, false);
      if (missing.ok) return;
      assert.equal(missing.status, 404);

      const first = store.createLectorDevice("Uno", new Date(clock.now()).toISOString());
      const second = store.createLectorDevice("Dos", new Date(clock.now()).toISOString());
      assert.equal(store.updateDevice(first.deviceId, { role: "admin" }).ok, true);
      const lastAdmin = store.updateDevice(first.deviceId, { role: "lector" });
      assert.equal(lastAdmin.ok, false);
      if (lastAdmin.ok) return;
      assert.equal(lastAdmin.status, 409);

      assert.equal(store.updateDevice(second.deviceId, { role: "admin" }).ok, true);
      const demote = store.updateDevice(first.deviceId, { role: "lector" });
      assert.equal(demote.ok, true);
      if (!demote.ok) return;
      assert.equal(demote.device.role, "lector");

      const revokedAt = new Date(clock.now()).toISOString();
      assert.equal(store.revokeDevice(first.deviceId, revokedAt).ok, true);
      const revoked = store.updateDevice(first.deviceId, { name: "Nadie" });
      assert.equal(revoked.ok, false);
      if (revoked.ok) return;
      assert.equal(revoked.status, 404);
    } finally {
      store.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});

const BARRIER_TIMEOUT_MS = 5_000;
const BARRIER_OPEN = 1;
const BARRIER_ABORT = -1;

async function runBarrierWorker(script: string, workerData: Record<string, unknown>, gate: Int32Array): Promise<void> {
  const worker = new Worker(script, {
    eval: true,
    execArgv: ["--import", "tsx"],
    workerData,
  });
  const abortGate = () => {
    Atomics.compareExchange(gate, 1, 0, BARRIER_ABORT);
    Atomics.notify(gate, 1);
  };
  try {
    await new Promise<void>((resolve, reject) => {
      worker.once("error", (err) => {
        abortGate();
        reject(err);
      });
      worker.once("exit", (code) => {
        if (code !== 0) {
          abortGate();
          reject(new Error(`Worker salió con código ${code}`));
        } else {
          resolve();
        }
      });
    });
  } finally {
    abortGate();
    await worker.terminate();
  }
}

describe("inicialización WAL y busy_timeout", () => {
  it("espera al lock de SQLite durante PRAGMA journal_mode = WAL", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "bootleague-auth-wal-lock-"));
    const dbPath = path.join(dir, "auth.db");
    const clock = manualClock(1_000_000);
    // Preparar una base mínima en modo rollback (delete) para que journal_mode = WAL requiera lock exclusivo.
    const seed = new DatabaseSync(dbPath);
    seed.exec("CREATE TABLE seed (id INTEGER PRIMARY KEY);");
    seed.close();

    const sab = new SharedArrayBuffer(8);
    const gate = new Int32Array(sab);
    const holderScript = `
      import { workerData } from "node:worker_threads";
      import { DatabaseSync } from "node:sqlite";
      const { dbPath, sab, holdMs } = workerData;
      const gate = new Int32Array(sab);
      const db = new DatabaseSync(dbPath);
      try {
        db.exec("PRAGMA busy_timeout = 5000;");
        db.exec("BEGIN IMMEDIATE;");
        Atomics.store(gate, 0, 1);
        Atomics.notify(gate, 0);
        Atomics.wait(gate, 1, 0, holdMs);
        db.exec("COMMIT;");
      } finally {
        db.close();
      }
    `;
    const worker = new Worker(holderScript, {
      eval: true,
      workerData: { dbPath, sab, holdMs: 250 },
    });
    let workerError: unknown;
    const exited = new Promise<void>((resolve) => {
      worker.once("error", (err) => {
        workerError = err;
        Atomics.store(gate, 0, -1);
        Atomics.notify(gate, 0);
      });
      worker.once("exit", (code) => {
        if (code !== 0 && !workerError) {
          workerError = new Error(`Worker salió con código ${code}`);
        }
        Atomics.store(gate, 0, -1);
        Atomics.notify(gate, 0);
        resolve();
      });
    });
    let store: ReturnType<typeof createAuthStore> | undefined;
    try {
      const deadline = Date.now() + BARRIER_TIMEOUT_MS;
      while (Atomics.load(gate, 0) === 0) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) throw new Error("Timeout esperando al lock del worker");
        Atomics.wait(gate, 0, 0, remaining);
      }
      if (workerError) {
        throw workerError;
      }

      store = createAuthStore({ dbPath, clock });
      const created = store.createLectorDevice("WAL Test", new Date(clock.now()).toISOString());
      const devices = store.listDevices();
      assert.equal(devices.length, 1);
      assert.equal(devices[0]?.id, created.deviceId);
      assert.equal(devices[0]?.role, "lector");

      const checkDb = new DatabaseSync(dbPath, { readOnly: true });
      try {
        const mode = checkDb.prepare("PRAGMA journal_mode;").get() as { journal_mode: string };
        assert.equal(mode.journal_mode.toLowerCase(), "wal");
      } finally {
        checkDb.close();
      }
    } finally {
      Atomics.store(gate, 1, 1);
      Atomics.notify(gate, 1);
      await exited;
      await worker.terminate();
      store?.close();
      await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
    if (workerError) {
      throw workerError;
    }
  });

  it("permite inicializar dos conexiones createAuthStore concurrentemente sobre el mismo archivo en modo WAL", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "bootleague-auth-wal-concurrent-"));
    const dbPath = path.join(dir, "auth.db");
    const clock = manualClock(1_000_000);
    const authStoreUrl = new URL("../src/authStore.ts", import.meta.url).href;
    const clockUrl = new URL("../src/clock.ts", import.meta.url).href;
    const sab = new SharedArrayBuffer(8);
    const gate = new Int32Array(sab);
    const initScript = `
      import { workerData } from "node:worker_threads";
      import { createAuthStore } from ${JSON.stringify(authStoreUrl)};
      import { manualClock } from ${JSON.stringify(clockUrl)};
      const BARRIER_OPEN = ${BARRIER_OPEN};
      const BARRIER_ABORT = ${BARRIER_ABORT};
      const { sab, dbPath, nowMs, barrierTimeoutMs } = workerData;
      const gate = new Int32Array(sab);
      let store;
      try {
        const arrived = Atomics.add(gate, 0, 1) + 1;
        if (arrived === 2) {
          Atomics.compareExchange(gate, 1, 0, BARRIER_OPEN);
          Atomics.notify(gate, 1);
        } else {
          const deadline = Date.now() + barrierTimeoutMs;
          while (true) {
            const state = Atomics.load(gate, 1);
            if (state === BARRIER_OPEN) break;
            if (state === BARRIER_ABORT) throw new Error("Barrera abortada");
            const remaining = deadline - Date.now();
            if (remaining <= 0) {
              Atomics.compareExchange(gate, 1, 0, BARRIER_ABORT);
              Atomics.notify(gate, 1);
              throw new Error("Timeout en barrera");
            }
            Atomics.wait(gate, 1, 0, remaining);
          }
        }
        store = createAuthStore({ dbPath, clock: manualClock(nowMs) });
        store.listDevices();
      } catch (err) {
        Atomics.compareExchange(gate, 1, 0, BARRIER_ABORT);
        Atomics.notify(gate, 1);
        throw err;
      } finally {
        store?.close();
      }
    `;
    try {
      const settled = await Promise.allSettled([
        runBarrierWorker(initScript, { sab, dbPath, nowMs: clock.now(), barrierTimeoutMs: BARRIER_TIMEOUT_MS }, gate),
        runBarrierWorker(initScript, { sab, dbPath, nowMs: clock.now(), barrierTimeoutMs: BARRIER_TIMEOUT_MS }, gate),
      ]);
      const rejected = settled.filter((r): r is PromiseRejectedResult => r.status === "rejected");
      if (rejected.length > 0) {
        throw rejected[0]!.reason;
      }

      const checkDb = new DatabaseSync(dbPath, { readOnly: true });
      try {
        const mode = checkDb.prepare("PRAGMA journal_mode;").get() as { journal_mode: string };
        assert.equal(mode.journal_mode.toLowerCase(), "wal");
        const metaRow = checkDb.prepare("SELECT COUNT(*) AS cnt FROM meta;").get() as { cnt: number };
        assert.equal(metaRow.cnt, 2);
      } finally {
        checkDb.close();
      }

      const verify = createAuthStore({ dbPath, clock });
      try {
        const nowIso = new Date(clock.now()).toISOString();
        const d1 = verify.createLectorDevice("Uno", nowIso);
        assert.equal(verify.updateDevice(d1.deviceId, { role: "admin" }).ok, true);
        assert.equal(verify.updateDevice(d1.deviceId, { role: "lector" }).status, 409);
      } finally {
        verify.close();
      }
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });
});
