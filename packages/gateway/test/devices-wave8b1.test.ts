import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import { Worker } from "node:worker_threads";
import { createAuthStore, normalizeDeviceName } from "../src/authStore.ts";
import { manualClock } from "../src/clock.ts";
import { loadConfig } from "../src/config.ts";
import { createApp } from "../src/server.ts";

const MASTER_TOKEN = "master-token-wave8b1-devices-00000";

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) await fn();
  }
});

async function startGateway() {
  const dir = mkdtempSync(path.join(tmpdir(), "bootleague-devices-w8b1-"));
  const clock = manualClock(Date.parse("2026-12-26T10:00:00.000Z"));
  const dbPath = path.join(dir, "auth.db");
  const config = loadConfig(
    {
      NODE_ENV: "test",
      BOOTLEAGUE_TOKEN: MASTER_TOKEN,
      CATALOG_PATH: path.join(dir, "catalog.json"),
      BOOTLEAGUE_AUTH_DB: dbPath,
      ACE_BASE: "http://127.0.0.1:6878",
    },
    clock,
  );
  const app = createApp(config);
  app.listen(0, "127.0.0.1");
  await once(app, "listening");
  const addr = app.address();
  assert.ok(addr && typeof addr !== "string");
  cleanups.push(async () => {
    await app.shutdown();
    rmSync(dir, { recursive: true, force: true });
  });
  return { base: `http://127.0.0.1:${addr.port}`, dbPath, clock };
}

async function pairDevice(base: string, name: string): Promise<{ token: string; id: string }> {
  const issueRes = await fetch(`${base}/v1/pairing`, {
    method: "POST",
    headers: { authorization: `Bearer ${MASTER_TOKEN}` },
  });
  assert.equal(issueRes.status, 201);
  const { code } = (await issueRes.json()) as { code: string };
  const redeemRes = await fetch(`${base}/v1/pairing/redeem`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code, name }),
  });
  assert.equal(redeemRes.status, 201);
  const { token } = (await redeemRes.json()) as { token: string };
  const meRes = await fetch(`${base}/v1/me`, {
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(meRes.status, 200);
  const { deviceId } = (await meRes.json()) as { deviceId: string };
  return { token, id: deviceId };
}

const BARRIER_TIMEOUT_MS = 5_000;
const BARRIER_OPEN = 1;
const BARRIER_ABORT = -1;

type WorkerOp = "demote" | "revoke";

interface WorkerRunResult {
  ok: boolean;
  status: number;
}

interface WorkerRunOptions {
  sab: SharedArrayBuffer;
  dbPath: string;
  op: WorkerOp;
  deviceId: string;
  nowIso: string;
  nowMs: number;
  barrierTimeoutMs?: number;
  fault?: "before-barrier";
  onWorker?: (worker: Worker) => void;
  onReady?: () => void;
}

type WorkerMessage =
  | { type: "ready" }
  | { type: "result"; ok: boolean; status: number };

function buildAuthWorkerScript(authStoreUrl: string, clockUrl: string): string {
  return `
    import { parentPort, workerData } from "node:worker_threads";
    import { createAuthStore } from ${JSON.stringify(authStoreUrl)};
    import { manualClock } from ${JSON.stringify(clockUrl)};

    const BARRIER_OPEN = ${BARRIER_OPEN};
    const BARRIER_ABORT = ${BARRIER_ABORT};
    const { sab, dbPath, op, deviceId, nowIso, nowMs, barrierTimeoutMs, fault } = workerData;
    const gate = new Int32Array(sab);
    const store = createAuthStore({ dbPath, clock: manualClock(nowMs) });
    try {
      parentPort.postMessage({ type: "ready" });
      if (fault === "before-barrier") {
        throw new Error("fallo simulado antes de la barrera");
      }
      const arrived = Atomics.add(gate, 0, 1) + 1;
      if (arrived === 2) {
        Atomics.compareExchange(gate, 1, 0, BARRIER_OPEN);
        Atomics.notify(gate, 1);
      } else {
        const deadline = Date.now() + barrierTimeoutMs;
        while (true) {
          const state = Atomics.load(gate, 1);
          if (state === BARRIER_OPEN) break;
          if (state === BARRIER_ABORT) {
            throw new Error("Barrera abortada por el otro worker");
          }
          const remaining = deadline - Date.now();
          if (remaining <= 0) {
            Atomics.compareExchange(gate, 1, 0, BARRIER_ABORT);
            Atomics.notify(gate, 1);
            throw new Error(\`Timeout esperando en la barrera tras \${barrierTimeoutMs} ms\`);
          }
          const waitResult = Atomics.wait(gate, 1, 0, remaining);
          if (waitResult === "timed-out") {
            const afterState = Atomics.load(gate, 1);
            if (afterState === BARRIER_OPEN) break;
            if (afterState === BARRIER_ABORT) {
              throw new Error("Barrera abortada por el otro worker");
            }
            Atomics.compareExchange(gate, 1, 0, BARRIER_ABORT);
            Atomics.notify(gate, 1);
            throw new Error(\`Timeout esperando en la barrera tras \${barrierTimeoutMs} ms\`);
          }
        }
      }
      const res = op === "demote"
        ? store.updateDevice(deviceId, { role: "lector" })
        : store.revokeDevice(deviceId, nowIso);
      parentPort.postMessage({ type: "result", ok: res.ok, status: res.status });
    } catch (err) {
      Atomics.compareExchange(gate, 1, 0, BARRIER_ABORT);
      Atomics.notify(gate, 1);
      throw err;
    } finally {
      store.close();
    }
  `;
}

async function runAuthWorker(options: WorkerRunOptions): Promise<WorkerRunResult> {
  const authStoreUrl = new URL("../src/authStore.ts", import.meta.url).href;
  const clockUrl = new URL("../src/clock.ts", import.meta.url).href;
  const gate = new Int32Array(options.sab);
  const barrierTimeoutMs = options.barrierTimeoutMs ?? BARRIER_TIMEOUT_MS;
  const worker = new Worker(buildAuthWorkerScript(authStoreUrl, clockUrl), {
    eval: true,
    execArgv: ["--import", "tsx"],
    workerData: {
      sab: options.sab,
      dbPath: options.dbPath,
      op: options.op,
      deviceId: options.deviceId,
      nowIso: options.nowIso,
      nowMs: options.nowMs,
      barrierTimeoutMs,
      fault: options.fault,
    },
  });
  const abortGate = () => {
    Atomics.compareExchange(gate, 1, 0, BARRIER_ABORT);
    Atomics.notify(gate, 1);
  };

  let result: WorkerRunResult | undefined;
  try {
    options.onWorker?.(worker);
    return await new Promise<WorkerRunResult>((resolve, reject) => {
      worker.on("message", (msg: WorkerMessage) => {
        if (msg.type === "ready") {
          options.onReady?.();
        } else {
          result = { ok: msg.ok, status: msg.status };
        }
      });
      worker.once("error", (err) => {
        abortGate();
        reject(err);
      });
      worker.once("exit", (code) => {
        if (code !== 0) {
          abortGate();
          reject(new Error(`Worker salió con código ${code}`));
        } else if (!result) {
          abortGate();
          reject(new Error("Worker terminó sin respuesta"));
        } else {
          resolve(result);
        }
      });
    });
  } finally {
    abortGate();
    await worker.terminate();
  }
}

function startWorkerWithReady(
  options: Omit<WorkerRunOptions, "onReady">,
): { ready: Promise<void>; done: Promise<WorkerRunResult> } {
  let resolveReady!: () => void;
  let rejectReady!: (err: unknown) => void;
  const ready = new Promise<void>((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });
  const done = runAuthWorker({
    ...options,
    onReady: () => resolveReady(),
  }).catch((err) => {
    rejectReady(err);
    throw err;
  });
  return { ready, done };
}

function setupTempAdmins() {
  const dir = mkdtempSync(path.join(tmpdir(), "bootleague-auth-atomic-"));
  const dbPath = path.join(dir, "auth.db");
  const clock = manualClock(Date.parse("2026-12-26T10:00:00.000Z"));
  const setup = createAuthStore({ dbPath, clock });
  const nowIso = new Date(clock.now()).toISOString();
  try {
    const d1 = setup.createLectorDevice("Admin 1", nowIso);
    const d2 = setup.createLectorDevice("Admin 2", nowIso);
    assert.equal(setup.updateDevice(d1.deviceId, { role: "admin" }).ok, true);
    assert.equal(setup.updateDevice(d2.deviceId, { role: "admin" }).ok, true);
    return { dir, dbPath, clock, nowIso, d1, d2 };
  } finally {
    setup.close();
  }
}

describe("wave 8b1: gestión de dispositivos y protección atómica", () => {
  it("rechaza caracteres de control y ancho cero en normalizeDeviceName y PATCH", async () => {
    assert.equal(normalizeDeviceName("Salón\u0000TV"), null);
    assert.equal(normalizeDeviceName("Salón\nTV"), null);
    assert.equal(normalizeDeviceName("Salón\tTV"), null);
    assert.equal(normalizeDeviceName("Salón\u200bTV"), null);
    assert.equal(normalizeDeviceName("Salón\u007fTV"), null);
    assert.equal(normalizeDeviceName("  Salón   TV  "), "Salón TV");

    const { base } = await startGateway();
    const dev = await pairDevice(base, "Salón");

    const badRes = await fetch(`${base}/v1/devices/${dev.id}`, {
      method: "PATCH",
      headers: {
        authorization: `Bearer ${MASTER_TOKEN}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ name: "Mal\u0007Nombre" }),
    });
    assert.equal(badRes.status, 400);
  });

  it("un lector no puede cambiar rol ni revocar dispositivos", async () => {
    const { base } = await startGateway();
    const lector = await pairDevice(base, "Móvil");
    const other = await pairDevice(base, "Tablet");

    const patchSelf = await fetch(`${base}/v1/devices/${lector.id}`, {
      method: "PATCH",
      headers: {
        authorization: `Bearer ${lector.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ role: "admin" }),
    });
    assert.equal(patchSelf.status, 403);

    const deleteOther = await fetch(`${base}/v1/devices/${other.id}`, {
      method: "DELETE",
      headers: { authorization: `Bearer ${lector.token}` },
    });
    assert.equal(deleteOther.status, 403);
  });

  it("un admin degradado con sesión abierta pierde permisos al instante y un revocado recibe 401", async () => {
    const { base } = await startGateway();
    const adminA = await pairDevice(base, "Admin A");
    const adminB = await pairDevice(base, "Admin B");

    for (const dev of [adminA, adminB]) {
      const promote = await fetch(`${base}/v1/devices/${dev.id}`, {
        method: "PATCH",
        headers: {
          authorization: `Bearer ${MASTER_TOKEN}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ role: "admin" }),
      });
      assert.equal(promote.status, 200);
    }

    const beforeList = await fetch(`${base}/v1/devices`, {
      headers: { authorization: `Bearer ${adminA.token}` },
    });
    assert.equal(beforeList.status, 200);

    // Auto-degradación permitida porque queda adminB.
    const demoteSelf = await fetch(`${base}/v1/devices/${adminA.id}`, {
      method: "PATCH",
      headers: {
        authorization: `Bearer ${adminA.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ role: "lector" }),
    });
    assert.equal(demoteSelf.status, 200);

    const afterList = await fetch(`${base}/v1/devices`, {
      headers: { authorization: `Bearer ${adminA.token}` },
    });
    assert.equal(afterList.status, 403);

    // Revocar adminB (último admin registrado) debe fallar con 409.
    const revokeLast = await fetch(`${base}/v1/devices/${adminB.id}`, {
      method: "DELETE",
      headers: { authorization: `Bearer ${adminB.token}` },
    });
    assert.equal(revokeLast.status, 409);

    // Revocar lector adminA funciona y le invalida al instante con 401.
    const revokeLector = await fetch(`${base}/v1/devices/${adminA.id}`, {
      method: "DELETE",
      headers: { authorization: `Bearer ${adminB.token}` },
    });
    assert.equal(revokeLector.status, 200);

    const afterRevoke = await fetch(`${base}/v1/me`, {
      headers: { authorization: `Bearer ${adminA.token}` },
    });
    assert.equal(afterRevoke.status, 401);
  });

  it("dos operaciones concurrentes sobre el último admin permiten solo una y devuelven 409 en la otra", async () => {
    const { base } = await startGateway();
    const adminA = await pairDevice(base, "Admin A");
    const adminB = await pairDevice(base, "Admin B");

    for (const dev of [adminA, adminB]) {
      const promote = await fetch(`${base}/v1/devices/${dev.id}`, {
        method: "PATCH",
        headers: {
          authorization: `Bearer ${MASTER_TOKEN}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ role: "admin" }),
      });
      assert.equal(promote.status, 200);
    }

    const [resA, resB] = await Promise.all([
      fetch(`${base}/v1/devices/${adminA.id}`, {
        method: "PATCH",
        headers: {
          authorization: `Bearer ${adminA.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ role: "lector" }),
      }),
      fetch(`${base}/v1/devices/${adminB.id}`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${adminB.token}` },
      }),
    ]);

    const statuses = [resA.status, resB.status].sort((x, y) => x - y);
    assert.deepEqual(statuses, [200, 409]);
  });

  it("protege atómicamente el último admin entre dos conexiones SQLite distintas", async () => {
    const { dir, dbPath, clock, nowIso, d1, d2 } = setupTempAdmins();
    const workers: Worker[] = [];

    try {
      const sab = new SharedArrayBuffer(8);
      // Esperar a que la primera conexión termine createAuthStore() evita la carrera de
      // inicialización de WAL en authStore.ts antes de PRAGMA busy_timeout; ambas operaciones
      // siguen compitiendo simultáneamente en la barrera Atómica.
      const w1 = startWorkerWithReady({
        sab,
        dbPath,
        op: "demote",
        deviceId: d1.deviceId,
        nowIso,
        nowMs: clock.now(),
        onWorker: (w) => workers.push(w),
      });
      try {
        await w1.ready;
      } catch (err) {
        await Promise.allSettled([w1.done]);
        throw err;
      }
      const w2 = runAuthWorker({
        sab,
        dbPath,
        op: "revoke",
        deviceId: d2.deviceId,
        nowIso,
        nowMs: clock.now(),
        onWorker: (w) => workers.push(w),
      });
      const [r1, r2] = await Promise.all([w1.done, w2]);

      const statuses = [r1.status, r2.status].sort((x, y) => x - y);
      assert.deepEqual(statuses, [200, 409]);

      const verify = createAuthStore({ dbPath, clock });
      try {
        const admins = verify.listDevices().filter((d) => d.role === "admin" && !d.revokedAt);
        assert.equal(admins.length, 1);
      } finally {
        verify.close();
      }
    } finally {
      await Promise.allSettled(workers.map((w) => w.terminate()));
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("la barrera del worker falla con timeout acotado si no llega el otro worker", async () => {
    const { dir, dbPath, clock, nowIso, d1 } = setupTempAdmins();
    let terminateCalls = 0;
    let exited = false;

    try {
      const sab = new SharedArrayBuffer(8);
      const startedAt = Date.now();
      await assert.rejects(
        runAuthWorker({
          sab,
          dbPath,
          op: "demote",
          deviceId: d1.deviceId,
          nowIso,
          nowMs: clock.now(),
          barrierTimeoutMs: 200,
          onWorker: (worker) => {
            const origTerminate = worker.terminate.bind(worker);
            worker.terminate = () => {
              terminateCalls += 1;
              return origTerminate();
            };
            worker.once("exit", () => {
              exited = true;
            });
          },
        }),
        /Timeout esperando en la barrera tras 200 ms/,
      );
      const elapsedMs = Date.now() - startedAt;
      assert.ok(elapsedMs < 4_000, `Timeout excesivo: ${elapsedMs} ms`);
      assert.equal(terminateCalls, 1);
      assert.equal(exited, true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("aborta la barrera y termina ambos workers en finally cuando un worker falla", async () => {
    const { dir, dbPath, clock, nowIso, d1, d2 } = setupTempAdmins();
    const workers: Worker[] = [];
    const terminateCalls = new Map<Worker, number>();
    const exitStates = new Map<Worker, boolean>();

    const trackWorker = (worker: Worker) => {
      workers.push(worker);
      terminateCalls.set(worker, 0);
      exitStates.set(worker, false);
      const origTerminate = worker.terminate.bind(worker);
      worker.terminate = () => {
        terminateCalls.set(worker, (terminateCalls.get(worker) ?? 0) + 1);
        return origTerminate();
      };
      worker.once("exit", () => {
        exitStates.set(worker, true);
      });
    };

    try {
      const sab = new SharedArrayBuffer(8);
      const startedAt = Date.now();
      const peer = startWorkerWithReady({
        sab,
        dbPath,
        op: "revoke",
        deviceId: d2.deviceId,
        nowIso,
        nowMs: clock.now(),
        barrierTimeoutMs: 10_000,
        onWorker: trackWorker,
      });
      try {
        await peer.ready;
      } catch (err) {
        await Promise.allSettled([peer.done]);
        throw err;
      }
      const failing = runAuthWorker({
        sab,
        dbPath,
        op: "demote",
        deviceId: d1.deviceId,
        nowIso,
        nowMs: clock.now(),
        barrierTimeoutMs: 10_000,
        fault: "before-barrier",
        onWorker: trackWorker,
      });
      const results = await Promise.allSettled([failing, peer.done]);
      const elapsedMs = Date.now() - startedAt;
      assert.ok(elapsedMs < 4_500, `El peer no abortó a tiempo: ${elapsedMs} ms`);
      assert.equal(results[0].status, "rejected");
      assert.equal(results[1].status, "rejected");
      assert.match(String(results[0].reason), /fallo simulado antes de la barrera/);
      assert.match(String(results[1].reason), /Barrera abortada por el otro worker/);
      assert.equal(workers.length, 2);
      for (const worker of workers) {
        assert.equal(terminateCalls.get(worker), 1);
        assert.equal(exitStates.get(worker), true);
      }

      const verify = createAuthStore({ dbPath, clock });
      try {
        const admins = verify.listDevices().filter((d) => d.role === "admin" && !d.revokedAt);
        assert.equal(admins.length, 2);
      } finally {
        verify.close();
      }
    } finally {
      await Promise.allSettled(workers.map((w) => w.terminate()));
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("termina el worker en finally y aborta la barrera si onWorker lanza una excepción", async () => {
    const { dir, dbPath, clock, nowIso, d1 } = setupTempAdmins();
    let terminateCalls = 0;
    let exited = false;
    let capturedWorker: Worker | undefined;

    try {
      const sab = new SharedArrayBuffer(8);
      const gate = new Int32Array(sab);
      await assert.rejects(
        runAuthWorker({
          sab,
          dbPath,
          op: "demote",
          deviceId: d1.deviceId,
          nowIso,
          nowMs: clock.now(),
          barrierTimeoutMs: 10_000,
          onWorker: (worker) => {
            capturedWorker = worker;
            const origTerminate = worker.terminate.bind(worker);
            worker.terminate = () => {
              terminateCalls += 1;
              return origTerminate();
            };
            worker.once("exit", () => {
              exited = true;
            });
            throw new Error("fallo simulado en onWorker");
          },
        }),
        /fallo simulado en onWorker/,
      );
      assert.equal(terminateCalls, 1);
      assert.equal(exited, true);
      assert.equal(Atomics.load(gate, 1), BARRIER_ABORT);
    } finally {
      if (capturedWorker) {
        await capturedWorker.terminate();
      }
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
