import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import { startMock } from "../../mock-engine/src/server.ts";
import { createAuthStore } from "../src/authStore.ts";
import { manualClock } from "../src/clock.ts";
import { loadConfig } from "../src/config.ts";
import { normalizeDeviceUserCode } from "../src/deviceFlow.ts";
import { createApp } from "../src/server.ts";
import { TOKEN } from "./stack.ts";

async function startPurgeStack() {
  const clock = manualClock(Date.parse("2026-12-29T10:00:00.000Z"));
  const mock = await startMock();
  const dir = await mkdtemp(path.join(tmpdir(), "bootleague-purge-"));
  const catalogPath = path.join(dir, "catalog.json");
  const authDbPath = path.join(dir, "auth.db");
  const authStore = createAuthStore({ dbPath: authDbPath, clock });
  const config = loadConfig({
    BOOTLEAGUE_TOKEN: TOKEN,
    ACE_BASE: mock.url,
    CATALOG_PATH: catalogPath,
    BOOTLEAGUE_AUTH_DB: authDbPath,
    BOOTLEAGUE_SECURE_COOKIE: "false",
    SESSION_VIEWER_GRACE_MS: "0",
    NODE_ENV: "test",
  }, clock);
  const app = createApp(config, {
    authStore,
    enablePublicListener: true,
    healthReportThrottleMs: 0,
  });
  await new Promise<void>((resolve) => app.listen(0, "127.0.0.1", resolve));
  await new Promise<void>((resolve) => app.publicServer!.listen(0, "127.0.0.1", resolve));
  const adminBase = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  const publicBase = `http://127.0.0.1:${(app.publicServer!.address() as AddressInfo).port}`;
  return {
    clock,
    authDbPath,
    authStore,
    adminBase,
    publicBase,
    async close() {
      await app.shutdown();
      await mock.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

function inspectDb(dbPath: string) {
  const db = new DatabaseSync(dbPath);
  try {
    db.exec("PRAGMA foreign_keys = ON;");
    const fkEnabled = (db.prepare("PRAGMA foreign_keys").get() as { foreign_keys: number }).foreign_keys;
    assert.equal(fkEnabled, 1, "PRAGMA foreign_keys debe devolver 1");
    const fkViolations = db.prepare("PRAGMA foreign_key_check").all();
    const schemaRows = db
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND sql IS NOT NULL")
      .all() as Array<{ sql: string }>;
    const counts = {
      accounts: (db.prepare("SELECT COUNT(*) AS n FROM accounts").get() as { n: number }).n,
      devices: (db.prepare("SELECT COUNT(*) AS n FROM devices").get() as { n: number }).n,
      invites: (db.prepare("SELECT COUNT(*) AS n FROM invites").get() as { n: number }).n,
      deviceFlow: (db.prepare("SELECT COUNT(*) AS n FROM device_flow_requests").get() as { n: number }).n,
    };
    return { fkEnabled, fkViolations, schemaSql: schemaRows.map((r) => r.sql).join("\n"), counts };
  } finally {
    db.close();
  }
}

describe("Bloque 2: purga transaccional de cuentas y dispositivos revocados", () => {
  it("esquema sin ON DELETE CASCADE, respeta foreign_keys y borra dispositivo revocado con todas sus referencias", async () => {
    const stack = await startPurgeStack();
    try {
      const nowIso = new Date(stack.clock.now()).toISOString();
      const acc = stack.authStore.createAccount("Familia", nowIso);
      const invite = stack.authStore.createInvite(
        acc.id,
        nowIso,
        new Date(stack.clock.now() + 72 * 3_600_000).toISOString(),
      );
      assert.equal(invite.ok, true);
      if (!invite.ok) throw new Error("invite");

      // Dispositivo 1 creado vía invitación (referenciado en invites.used_device_id).
      const redeemed = stack.authStore.redeemInvite(invite.token, "Móvil Padre", stack.clock.now(), 8);
      assert.equal(redeemed.ok, true);
      if (!redeemed.ok) throw new Error("redeem");

      // Dispositivo 2 creado vía Device Flow aprobado por Dispositivo 1
      // (Dispositivo 1 referenciado en approved_by_device_id; Dispositivo 2 en issued_device_id).
      const started = stack.authStore.startDeviceFlow("Tele Salón", stack.clock.now());
      assert.equal(started.ok, true);
      if (!started.ok) throw new Error("start");
      const approved = stack.authStore.approveDeviceFlow({
        normalizedCode: normalizeDeviceUserCode(started.userCode)!,
        approverDeviceId: redeemed.deviceId,
        accountId: acc.id,
        nowMs: stack.clock.now(),
        maxDevicesPerAccount: 8,
      });
      assert.equal(approved.ok, true);
      if (!approved.ok) throw new Error("approve");

      // Antes de purgar: comprobar que no existe ON DELETE CASCADE en el esquema.
      const before = inspectDb(stack.authDbPath);
      assert.doesNotMatch(before.schemaSql, /ON\s+DELETE\s+CASCADE/i);
      assert.equal(before.counts.devices, 2);
      assert.equal(before.counts.invites, 1);
      assert.equal(before.counts.deviceFlow, 1);

      // No se puede purgar un dispositivo activo -> 409.
      const activePurge = await fetch(`${stack.adminBase}/v1/devices/${redeemed.deviceId}/purge`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${TOKEN}` },
      });
      assert.equal(activePurge.status, 409);
      assert.equal((await activePurge.json() as { code: string }).code, "device_not_revoked");

      // No se puede purgar master -> 400.
      const masterPurge = await fetch(`${stack.adminBase}/v1/devices/master/purge`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${TOKEN}` },
      });
      assert.equal(masterPurge.status, 400);
      assert.equal((await masterPurge.json() as { code: string }).code, "master_protected");

      // Inexistente -> 404.
      const missingPurge = await fetch(`${stack.adminBase}/v1/devices/no-existe/purge`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${TOKEN}` },
      });
      assert.equal(missingPurge.status, 404);

      // Revocar primero Dispositivo 1 y luego purgarlo.
      const rev = await fetch(`${stack.adminBase}/v1/devices/${redeemed.deviceId}`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${TOKEN}` },
      });
      assert.equal(rev.status, 200);

      const purged = await fetch(`${stack.adminBase}/v1/devices/${redeemed.deviceId}/purge`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${TOKEN}` },
      });
      assert.equal(purged.status, 200);
      assert.deepEqual(await purged.json(), { ok: true, purged: true });

      // Comprobar integridad referencial y limpieza completa.
      const after = inspectDb(stack.authDbPath);
      assert.deepEqual(after.fkViolations, []);
      assert.equal(after.counts.devices, 1);
      assert.equal(after.counts.invites, 0);
      assert.equal(after.counts.deviceFlow, 0);

      const listRes = await fetch(`${stack.adminBase}/v1/devices`, {
        headers: { authorization: `Bearer ${TOKEN}` },
      });
      const listBody = await listRes.json() as { devices: Array<{ id: string }> };
      assert.deepEqual(listBody.devices.map((d) => d.id), [approved.deviceId]);
    } finally {
      await stack.close();
    }
  });

  it("purga cuenta revocada con dispositivos, invitaciones y device_flow en orden de dependencias", async () => {
    const stack = await startPurgeStack();
    try {
      const nowIso = new Date(stack.clock.now()).toISOString();
      const acc = stack.authStore.createAccount("Casa Abuelos", nowIso);
      const otherAcc = stack.authStore.createAccount("Otra Cuenta", nowIso);

      // Dos invitaciones: una canjeada y otra pendiente.
      const inv1 = stack.authStore.createInvite(
        acc.id,
        nowIso,
        new Date(stack.clock.now() + 72 * 3_600_000).toISOString(),
      );
      const inv2 = stack.authStore.createInvite(
        acc.id,
        nowIso,
        new Date(stack.clock.now() + 72 * 3_600_000).toISOString(),
      );
      assert.equal(inv1.ok && inv2.ok, true);
      if (!inv1.ok) throw new Error("inv1");

      const dev1 = stack.authStore.redeemInvite(inv1.token, "iPad Abuela", stack.clock.now(), 8);
      assert.equal(dev1.ok, true);
      if (!dev1.ok) throw new Error("dev1");

      const flow = stack.authStore.startDeviceFlow("Fire TV", stack.clock.now());
      assert.equal(flow.ok, true);
      if (!flow.ok) throw new Error("flow");
      const dev2 = stack.authStore.approveDeviceFlow({
        normalizedCode: normalizeDeviceUserCode(flow.userCode)!,
        approverDeviceId: dev1.deviceId,
        accountId: acc.id,
        nowMs: stack.clock.now(),
        maxDevicesPerAccount: 8,
      });
      assert.equal(dev2.ok, true);

      // Cuenta activa no puede purgarse -> 409.
      const activePurge = await fetch(`${stack.adminBase}/v1/accounts/${acc.id}/purge`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${TOKEN}` },
      });
      assert.equal(activePurge.status, 409);
      assert.equal((await activePurge.json() as { code: string }).code, "account_not_revoked");

      // UUID inválido -> 400.
      const badUuid = await fetch(`${stack.adminBase}/v1/accounts/no-es-uuid/purge`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${TOKEN}` },
      });
      assert.equal(badUuid.status, 400);

      // Revocar primero la cuenta (cierra dispositivos e invitaciones pendientes).
      const rev = await fetch(`${stack.adminBase}/v1/accounts/${acc.id}`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${TOKEN}` },
      });
      assert.equal(rev.status, 200);

      // Simular anomalía defensiva: si hubiera un dispositivo activo ligado a cuenta revocada, rechaza con 409.
      const anomalyDev = stack.authStore.createLectorDevice("Anomalía", nowIso, acc.id);
      const blockedPurge = await fetch(`${stack.adminBase}/v1/accounts/${acc.id}/purge`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${TOKEN}` },
      });
      assert.equal(blockedPurge.status, 409);
      assert.equal((await blockedPurge.json() as { code: string }).code, "account_has_active_devices");

      // Revocamos el dispositivo anómalo y ahora sí purgamos.
      stack.authStore.revokeDevice(anomalyDev.deviceId, nowIso);

      const purged = await fetch(`${stack.adminBase}/v1/accounts/${acc.id}/purge`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${TOKEN}` },
      });
      assert.equal(purged.status, 200);
      assert.deepEqual(await purged.json(), {
        ok: true,
        purged: true,
        purgedDevices: 3,
        purgedInvites: 2,
      });

      const after = inspectDb(stack.authDbPath);
      assert.deepEqual(after.fkViolations, []);
      assert.equal(after.counts.accounts, 1);
      assert.equal(after.counts.devices, 0);
      assert.equal(after.counts.invites, 0);
      assert.equal(after.counts.deviceFlow, 0);

      // La otra cuenta sigue intacta.
      const remaining = stack.authStore.listAccounts();
      assert.deepEqual(remaining.map((a) => a.id), [otherAcc.id]);
    } finally {
      await stack.close();
    }
  });

  it("hace rollback completo si falla un paso intermedio de la transacción de purga", async () => {
    const stack = await startPurgeStack();
    try {
      const nowIso = new Date(stack.clock.now()).toISOString();
      const acc = stack.authStore.createAccount("Rollback Test", nowIso);
      const inv = stack.authStore.createInvite(
        acc.id,
        nowIso,
        new Date(stack.clock.now() + 72 * 3_600_000).toISOString(),
      );
      assert.equal(inv.ok, true);
      if (!inv.ok) throw new Error("inv");

      const dev = stack.authStore.redeemInvite(inv.token, "Tablet", stack.clock.now(), 8);
      assert.equal(dev.ok, true);
      if (!dev.ok) throw new Error("dev");

      const flow = stack.authStore.startDeviceFlow("TV", stack.clock.now());
      assert.equal(flow.ok, true);
      if (!flow.ok) throw new Error("flow");
      const approved = stack.authStore.approveDeviceFlow({
        normalizedCode: normalizeDeviceUserCode(flow.userCode)!,
        approverDeviceId: dev.deviceId,
        accountId: acc.id,
        nowMs: stack.clock.now(),
        maxDevicesPerAccount: 8,
      });
      assert.equal(approved.ok, true);

      // Revocamos la cuenta (y sus dispositivos).
      const rev = stack.authStore.revokeAccount(acc.id, nowIso);
      assert.equal(rev.ok, true);

      // Inyectamos un trigger BEFORE DELETE ON accounts para forzar un error al final de purgeAccount.
      const rawDb = new DatabaseSync(stack.authDbPath);
      try {
        rawDb.exec(`
          CREATE TRIGGER fail_account_delete
          BEFORE DELETE ON accounts
          BEGIN
            SELECT RAISE(ABORT, 'injected_account_purge_failure');
          END;
        `);
      } finally {
        rawDb.close();
      }

      assert.throws(() => stack.authStore.purgeAccount(acc.id), /eliminar definitivamente la cuenta/);

      // Verificar que NO se ha borrado ninguna fila hija (rollback atómico).
      const afterAccountFail = inspectDb(stack.authDbPath);
      assert.deepEqual(afterAccountFail.fkViolations, []);
      assert.equal(afterAccountFail.counts.accounts, 1);
      assert.equal(afterAccountFail.counts.devices, 2);
      assert.equal(afterAccountFail.counts.invites, 1);
      assert.equal(afterAccountFail.counts.deviceFlow, 1);

      // Mismo ensayo de rollback en purgeDevice con trigger BEFORE DELETE ON devices.
      const rawDb2 = new DatabaseSync(stack.authDbPath);
      try {
        rawDb2.exec(`
          CREATE TRIGGER fail_device_delete
          BEFORE DELETE ON devices
          BEGIN
            SELECT RAISE(ABORT, 'injected_device_purge_failure');
          END;
        `);
      } finally {
        rawDb2.close();
      }

      assert.throws(() => stack.authStore.purgeDevice(dev.deviceId), /eliminar definitivamente el dispositivo/);

      const afterDeviceFail = inspectDb(stack.authDbPath);
      assert.deepEqual(afterDeviceFail.fkViolations, []);
      assert.equal(afterDeviceFail.counts.accounts, 1);
      assert.equal(afterDeviceFail.counts.devices, 2);
      assert.equal(afterDeviceFail.counts.invites, 1);
      assert.equal(afterDeviceFail.counts.deviceFlow, 1);
    } finally {
      await stack.close();
    }
  });

  it("bloquea la purga en listener público (404), exige auth (401) y rol admin (403) en privado, y protege al último admin", async () => {
    const stack = await startPurgeStack();
    try {
      const nowIso = new Date(stack.clock.now()).toISOString();
      const acc = stack.authStore.createAccount("Familia", nowIso);
      const lector = stack.authStore.createLectorDevice("Lector", nowIso, acc.id);
      const adminDev = stack.authStore.createLectorDevice("Admin Extra", nowIso, null);
      const promoted = stack.authStore.updateDevice(adminDev.deviceId, { role: "admin" }, { allowLastAdmin: true });
      assert.equal(promoted.ok, true);

      const targetAcc = stack.authStore.createAccount("Revocada", nowIso);
      const targetDev = stack.authStore.createLectorDevice("Dispositivo Revocado", nowIso, targetAcc.id);
      stack.authStore.revokeAccount(targetAcc.id, nowIso);

      // Listener público -> siempre 404 (sin auth, con lector o con admin).
      for (const headers of [
        {},
        { authorization: `Bearer ${lector.token}` },
        { authorization: `Bearer ${TOKEN}` },
      ] as Record<string, string>[]) {
        const devPub = await fetch(`${stack.publicBase}/v1/devices/${targetDev.deviceId}/purge`, {
          method: "DELETE",
          headers,
        });
        assert.equal(devPub.status, 404);
        const accPub = await fetch(`${stack.publicBase}/v1/accounts/${targetAcc.id}/purge`, {
          method: "DELETE",
          headers,
        });
        assert.equal(accPub.status, 404);
      }

      // Listener privado sin auth -> 401.
      assert.equal((await fetch(`${stack.adminBase}/v1/devices/${targetDev.deviceId}/purge`, { method: "DELETE" })).status, 401);
      assert.equal((await fetch(`${stack.adminBase}/v1/accounts/${targetAcc.id}/purge`, { method: "DELETE" })).status, 401);

      // Listener privado con lector -> 403.
      assert.equal(
        (await fetch(`${stack.adminBase}/v1/devices/${targetDev.deviceId}/purge`, {
          method: "DELETE",
          headers: { authorization: `Bearer ${lector.token}` },
        })).status,
        403,
      );
      assert.equal(
        (await fetch(`${stack.adminBase}/v1/accounts/${targetAcc.id}/purge`, {
          method: "DELETE",
          headers: { authorization: `Bearer ${lector.token}` },
        })).status,
        403,
      );

      // Invariante último admin: un admin registrado activo no puede revocarse a sí mismo ni purgarse.
      const selfRevoke = await fetch(`${stack.adminBase}/v1/devices/${adminDev.deviceId}`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${adminDev.token}` },
      });
      assert.equal(selfRevoke.status, 409);

      const directPurgeAdmin = await fetch(`${stack.adminBase}/v1/devices/${adminDev.deviceId}/purge`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${adminDev.token}` },
      });
      assert.equal(directPurgeAdmin.status, 409);
      assert.equal((await directPurgeAdmin.json() as { code: string }).code, "device_not_revoked");
    } finally {
      await stack.close();
    }
  });

  it("B4: impide revocar y purgar una cuenta que contiene al último administrador registrado", async () => {
    const stack = await startPurgeStack();
    try {
      const nowIso = new Date(stack.clock.now()).toISOString();
      const acc = stack.authStore.createAccount("Cuenta Admin Única", nowIso);
      const dev = stack.authStore.createLectorDevice("Admin En Cuenta", nowIso, acc.id);
      // Promocionar el dispositivo a admin mediante updateDevice (vía API HTTP).
      const promoted = await fetch(`${stack.adminBase}/v1/devices/${dev.deviceId}`, {
        method: "PATCH",
        headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({ role: "admin" }),
      });
      assert.equal(promoted.status, 200);

      // 1. Revocar la cuenta debe rechazarse con 409 last_admin_protected sin mutar estado.
      const revokeRes = await fetch(`${stack.adminBase}/v1/accounts/${acc.id}`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${TOKEN}` },
      });
      assert.equal(revokeRes.status, 409);
      assert.equal((await revokeRes.json() as { code: string }).code, "last_admin_protected");

      // La cuenta y el dispositivo admin siguen intactos y activos.
      const accountsAfterRevoke = stack.authStore.listAccounts();
      assert.equal(accountsAfterRevoke.length, 1);
      assert.equal(accountsAfterRevoke[0]!.revokedAt, null);
      assert.equal(stack.authStore.activeDeviceRole(dev.deviceId), "admin");

      // 2. Purgar directamente también falla con 409 (cuenta no revocada).
      const directPurge = await fetch(`${stack.adminBase}/v1/accounts/${acc.id}/purge`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${TOKEN}` },
      });
      assert.equal(directPurge.status, 409);
      assert.equal((await directPurge.json() as { code: string }).code, "account_not_revoked");

      // 3. Defensa en profundidad: incluso si en SQLite la cuenta y el admin estuvieran marcados como
      // revocados sin otro admin activo en el sistema, purgeAccount() protege transaccionalmente el registro.
      const rawDb = new DatabaseSync(stack.authDbPath);
      try {
        rawDb.exec("PRAGMA foreign_keys = ON;");
        rawDb.prepare("UPDATE accounts SET revoked_at = ? WHERE id = ?").run(nowIso, acc.id);
        rawDb.prepare("UPDATE devices SET revoked_at = ? WHERE id = ?").run(nowIso, dev.deviceId);
      } finally {
        rawDb.close();
      }
      const blockedPurge = await fetch(`${stack.adminBase}/v1/accounts/${acc.id}/purge`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${TOKEN}` },
      });
      assert.equal(blockedPurge.status, 409);
      assert.equal((await blockedPurge.json() as { code: string }).code, "last_admin_protected");
      const midInspect = inspectDb(stack.authDbPath);
      assert.equal(midInspect.fkEnabled, 1);
      assert.deepEqual(midInspect.fkViolations, []);
      assert.equal(midInspect.counts.accounts, 1);
      assert.equal(midInspect.counts.devices, 1);

      // 4. Cuando existe otro administrador activo fuera de la cuenta, revocar y purgar sí se permite.
      const otherAdmin = stack.authStore.createLectorDevice("Admin Respaldo", nowIso, null);
      const promotedOther = stack.authStore.updateDevice(
        otherAdmin.deviceId,
        { role: "admin" },
        { allowLastAdmin: true },
      );
      assert.equal(promotedOther.ok, true);

      const allowedPurge = await fetch(`${stack.adminBase}/v1/accounts/${acc.id}/purge`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${TOKEN}` },
      });
      assert.equal(allowedPurge.status, 200);
      assert.deepEqual(await allowedPurge.json(), {
        ok: true,
        purged: true,
        purgedDevices: 1,
        purgedInvites: 0,
      });

      const finalInspect = inspectDb(stack.authDbPath);
      assert.equal(finalInspect.fkEnabled, 1);
      assert.deepEqual(finalInspect.fkViolations, []);
      assert.equal(finalInspect.counts.accounts, 0);
      assert.equal(finalInspect.counts.devices, 1);
    } finally {
      await stack.close();
    }
  });
});
