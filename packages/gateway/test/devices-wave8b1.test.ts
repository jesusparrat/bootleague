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
          authorization: `Bearer ${MASTER_TOKEN}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ role: "lector" }),
      }),
      fetch(`${base}/v1/devices/${adminB.id}`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${MASTER_TOKEN}` },
      }),
    ]);

    const statuses = [resA.status, resB.status].sort((x, y) => x - y);
    assert.deepEqual(statuses, [200, 409]);
  });

  it("protege atómicamente el último admin entre dos conexiones SQLite distintas", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "bootleague-auth-atomic-"));
    const dbPath = path.join(dir, "auth.db");
    const clock = manualClock(Date.parse("2026-12-26T10:00:00.000Z"));
    const setup = createAuthStore({ dbPath, clock });
    const nowIso = new Date(clock.now()).toISOString();
    const authStoreUrl = new URL("../src/authStore.ts", import.meta.url).href;
    const clockUrl = new URL("../src/clock.ts", import.meta.url).href;

    const runWorker = (
      sab: SharedArrayBuffer,
      op: "demote" | "revoke",
      deviceId: string,
    ): Promise<{ ok: boolean; status: number }> =>
      new Promise((resolve, reject) => {
        const script = `
          import { parentPort, workerData } from "node:worker_threads";
          import { createAuthStore } from ${JSON.stringify(authStoreUrl)};
          import { manualClock } from ${JSON.stringify(clockUrl)};

          const { sab, dbPath, op, deviceId, nowIso, nowMs } = workerData;
          const gate = new Int32Array(sab);
          const store = createAuthStore({ dbPath, clock: manualClock(nowMs) });
          try {
            const arrived = Atomics.add(gate, 0, 1) + 1;
            if (arrived === 2) {
              Atomics.store(gate, 1, 1);
              Atomics.notify(gate, 1);
            } else {
              while (Atomics.load(gate, 1) === 0) {
                Atomics.wait(gate, 1, 0, 5000);
              }
            }
            const res = op === "demote"
              ? store.updateDevice(deviceId, { role: "lector" })
              : store.revokeDevice(deviceId, nowIso);
            parentPort.postMessage({ ok: res.ok, status: res.status });
          } finally {
            store.close();
          }
        `;
        const worker = new Worker(script, {
          eval: true,
          execArgv: ["--import", "tsx"],
          workerData: { sab, dbPath, op, deviceId, nowIso, nowMs: clock.now() },
        });
        let result: { ok: boolean; status: number } | undefined;
        worker.once("message", (msg: { ok: boolean; status: number }) => {
          result = msg;
        });
        worker.once("error", reject);
        worker.once("exit", (code) => {
          if (code !== 0) reject(new Error(`Worker salió con código ${code}`));
          else if (!result) reject(new Error("Worker terminó sin respuesta"));
          else resolve(result);
        });
      });

    try {
      const d1 = setup.createLectorDevice("Admin 1", nowIso);
      const d2 = setup.createLectorDevice("Admin 2", nowIso);
      assert.equal(setup.updateDevice(d1.deviceId, { role: "admin" }).ok, true);
      assert.equal(setup.updateDevice(d2.deviceId, { role: "admin" }).ok, true);
      setup.close();

      const sab = new SharedArrayBuffer(8);
      const [r1, r2] = await Promise.all([
        runWorker(sab, "demote", d1.deviceId),
        runWorker(sab, "revoke", d2.deviceId),
      ]);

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
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
