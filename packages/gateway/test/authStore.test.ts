import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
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
