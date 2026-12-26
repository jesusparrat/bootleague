import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import { createAuthStore } from "../src/authStore.ts";
import { loadConfig } from "../src/config.ts";
import { createApp } from "../src/server.ts";
import { ace, headers, openSession, startStack, TOKEN } from "./stack.ts";

async function redeemLector(base: string, name?: string): Promise<string> {
  const issuedRes = await fetch(`${base}/v1/pairing`, {
    method: "POST",
    headers: headers(),
  });
  assert.equal(issuedRes.status, 201);
  const issued = await issuedRes.json() as { code: string };
  const redeemRes = await fetch(`${base}/v1/pairing/redeem`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(name ? { code: issued.code, name } : { code: issued.code }),
  });
  assert.equal(redeemRes.status, 201);
  const body = await redeemRes.json() as { token: string };
  return body.token;
}

function lectorHeaders(token: string, extra: Record<string, string> = {}): Record<string, string> {
  return { authorization: `Bearer ${token}`, ...extra };
}

function tokenHashesInDb(dbPath: string): string[] {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const rows = db.prepare("SELECT token_hash FROM devices").all() as { token_hash: string }[];
    return rows.map((row) => row.token_hash);
  } finally {
    db.close();
  }
}

describe("dispositivos y roles (Track A)", () => {
  it("dos canjes de emparejamiento generan tokens distintos y solo hashes en SQLite", async () => {
    const stack = await startStack();
    try {
      const tokenA = await redeemLector(stack.base, "Salón");
      const tokenB = await redeemLector(stack.base, "Cocina");
      assert.notEqual(tokenA, tokenB);
      assert.notEqual(tokenA, TOKEN);

      const hashes = tokenHashesInDb(stack.authDbPath);
      assert.equal(hashes.length, 2);
      assert.equal(hashes.includes(tokenA), false);
      assert.equal(hashes.includes(tokenB), false);

      const listRes = await fetch(`${stack.base}/v1/devices`, { headers: headers() });
      assert.equal(listRes.status, 200);
      const listBody = await listRes.json() as { devices: Array<Record<string, unknown>> };
      for (const device of listBody.devices) {
        assert.equal("token_hash" in device, false);
        assert.equal("tokenHash" in device, false);
      }
    } finally {
      await stack.close();
    }
  });

  it("el token maestro sigue siendo admin permanente", async () => {
    const stack = await startStack();
    try {
      const me = await fetch(`${stack.base}/v1/me`, { headers: headers() });
      assert.equal(me.status, 200);
      assert.deepEqual(await me.json(), { role: "admin", deviceId: "master" });
    } finally {
      await stack.close();
    }
  });

  it("el lector recibe 403 en rutas admin y 200 en lectura y salud", async () => {
    const stack = await startStack();
    try {
      const readerToken = await redeemLector(stack.base);
      const h = lectorHeaders(readerToken, { "content-type": "application/json" });

      const me = await fetch(`${stack.base}/v1/me`, { headers: lectorHeaders(readerToken) });
      assert.equal(me.status, 200);
      const meBody = await me.json() as { role: string; deviceId: string };
      assert.equal(meBody.role, "lector");

      for (const [method, urlPath, body] of [
        ["POST", "/v1/channels", { name: "X", acestreamId: ace("1") }],
        ["POST", "/v1/import/m3u", { text: "#EXTM3U\n" }],
        ["POST", "/v1/pairing", null],
        ["GET", "/v1/devices", null],
        ["PATCH", "/v1/devices/11111111-1111-4111-8111-111111111111", { name: "X" }],
        ["POST", "/v1/events", {
          sport: "f1",
          competition: "Fórmula 1",
          title: "GP",
          startsAt: "2026-12-22T18:00:00.000Z",
          timeKnown: true,
        }],
        ["DELETE", "/v1/events/11111111-1111-4111-8111-111111111111", null],
        ["DELETE", "/v1/sessions/11111111-1111-4111-8111-111111111111", null],
      ] as const) {
        const res = await fetch(`${stack.base}${urlPath}`, {
          method,
          headers: body ? h : lectorHeaders(readerToken),
          body: body ? JSON.stringify(body) : undefined,
        });
        assert.equal(res.status, 403, `${method} ${urlPath}`);
      }

      const catalog = await fetch(`${stack.base}/v1/catalog`, { headers: lectorHeaders(readerToken) });
      assert.equal(catalog.status, 200);
      const stats = await fetch(`${stack.base}/v1/stats`, { headers: lectorHeaders(readerToken) });
      assert.equal(stats.status, 200);

      const created = await fetch(`${stack.base}/v1/channels`, {
        method: "POST",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({ name: "Canal", acestreamId: ace("a") }),
      });
      const channel = await created.json() as { source: { id: string } };
      const health = await fetch(`${stack.base}/v1/sources/${channel.source.id}/health`, {
        method: "POST",
        headers: h,
        body: JSON.stringify({ ok: true, at: new Date().toISOString() }),
      });
      assert.equal(health.status, 200);
    } finally {
      await stack.close();
    }
  });

  it("revocar un dispositivo invalida Bearer y cookie HLS al siguiente request", async () => {
    const stack = await startStack();
    try {
      const readerToken = await redeemLector(stack.base);
      const me = await fetch(`${stack.base}/v1/me`, { headers: lectorHeaders(readerToken) });
      const { deviceId } = await me.json() as { deviceId: string };

      const created = await fetch(`${stack.base}/v1/channels`, {
        method: "POST",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({ name: "Canal C", acestreamId: ace("c") }),
      });
      assert.equal(created.status, 201);

      const opened = await fetch(`${stack.base}/v1/sessions`, {
        method: "POST",
        headers: lectorHeaders(readerToken, { "content-type": "application/json" }),
        body: JSON.stringify({ aceId: ace("c") }),
      });
      assert.equal(opened.status, 201);
      const cookiePair = (opened.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
      const session = await opened.json() as { manifestUrl: string };

      const revoke = await fetch(`${stack.base}/v1/devices/${deviceId}`, {
        method: "DELETE",
        headers: headers(),
      });
      assert.equal(revoke.status, 200);

      const bearerDenied = await fetch(`${stack.base}/v1/me`, { headers: lectorHeaders(readerToken) });
      assert.equal(bearerDenied.status, 401);

      const hlsDenied = await fetch(`${stack.base}${session.manifestUrl}`, {
        headers: { cookie: cookiePair },
      });
      assert.equal(hlsDenied.status, 401);
      const clearHeader = hlsDenied.headers.get("set-cookie") ?? "";
      assert.equal(clearHeader.includes("Max-Age=0"), true);
    } finally {
      await stack.close();
    }
  });

  it("cookie HLS legacy solo con exp devuelve 401 y limpia la cookie", async () => {
    const stack = await startStack({ hlsCookieTtlSec: 3600 });
    try {
      const store = createAuthStore({ dbPath: stack.authDbPath, clock: stack.clock });
      const secret = store.getHmacSecret();
      store.close();

      const exp = stack.clock.now() + 3_600_000;
      const payload = Buffer.from(JSON.stringify({ exp }), "utf8").toString("base64url");
      const sig = createHmac("sha256", secret).update(payload).digest("base64url");
      const legacyPair = `bootleague_hls=${payload}.${sig}`;

      const opened = await openSession(stack.base, ace("d"));
      const session = opened.body;

      const denied = await fetch(`${stack.base}${session.manifestUrl}`, {
        headers: { cookie: legacyPair },
      });
      assert.equal(denied.status, 401);
      assert.equal(denied.headers.get("set-cookie")?.includes("Max-Age=0"), true);
    } finally {
      await stack.close();
    }
  });

  it("DELETE /v1/devices/master devuelve 400", async () => {
    const stack = await startStack();
    try {
      const res = await fetch(`${stack.base}/v1/devices/master`, {
        method: "DELETE",
        headers: headers(),
      });
      assert.equal(res.status, 400);
    } finally {
      await stack.close();
    }
  });

  it("la cookie HLS sobrevive a un reinicio del gateway con la misma base de datos", async () => {
    const stack = await startStack();
    try {
      const opened = await openSession(stack.base, ace("e"));
      const cookiePair = (opened.response.headers.get("set-cookie") ?? "").split(";")[0] ?? "";

      await stack.shutdown();

      const clock = stack.clock;
      const config = loadConfig({
        BOOTLEAGUE_TOKEN: TOKEN,
        ACE_BASE: stack.mock.url,
        CATALOG_PATH: stack.catalogPath,
        BOOTLEAGUE_AUTH_DB: stack.authDbPath,
        SESSION_TTL_MS: "300000",
        NODE_ENV: "test",
      }, clock);
      const server2 = createApp(config);
      await new Promise<void>((resolve) => server2.listen(0, "127.0.0.1", resolve));
      const port = (server2.address() as import("node:net").AddressInfo).port;
      const base2 = `http://127.0.0.1:${port}`;

      const reopened = await openSession(base2, ace("f"));
      assert.equal(reopened.response.status, 201);

      const manifest = await fetch(`${base2}${reopened.body.manifestUrl}`, {
        headers: { cookie: cookiePair },
      });
      assert.equal(manifest.status, 200);
      await server2.shutdown();
    } finally {
      await stack.close();
    }
  });

  it("last_seen_at se actualiza como mucho una vez cada 60 s", async () => {
    const stack = await startStack();
    try {
      const readerToken = await redeemLector(stack.base);
      const h = lectorHeaders(readerToken);

      await fetch(`${stack.base}/v1/stats`, { headers: h });
      await fetch(`${stack.base}/v1/catalog`, { headers: h });
      const firstList = await fetch(`${stack.base}/v1/devices`, { headers: headers() });
      const devices1 = (await firstList.json() as { devices: { lastSeenAt: string | null }[] }).devices;
      const seen1 = devices1[0]?.lastSeenAt;
      assert.ok(seen1);

      await fetch(`${stack.base}/v1/stats`, { headers: h });
      const secondList = await fetch(`${stack.base}/v1/devices`, { headers: headers() });
      const seen2 = (await secondList.json() as { devices: { lastSeenAt: string | null }[] }).devices[0]?.lastSeenAt;
      assert.equal(seen2, seen1);

      await stack.clock.advance(61_000);
      await fetch(`${stack.base}/v1/stats`, { headers: h });
      const thirdList = await fetch(`${stack.base}/v1/devices`, { headers: headers() });
      const seen3 = (await thirdList.json() as { devices: { lastSeenAt: string | null }[] }).devices[0]?.lastSeenAt;
      assert.notEqual(seen3, seen1);
    } finally {
      await stack.close();
    }
  });

  it("el apagado del gateway cierra SQLite sin error", async () => {
    const stack = await startStack();
    try {
      await redeemLector(stack.base);
      await assert.doesNotReject(() => stack.shutdown());
      const db = new DatabaseSync(stack.authDbPath, { readOnly: true });
      db.close();
    } finally {
      await stack.close();
    }
  });
});

describe("PATCH /v1/devices/:id", () => {
  it("un admin actualiza name y role, persiste tras recarga y no filtra secretos", async () => {
    const stack = await startStack();
    const logs: string[] = [];
    const originalLog = console.log;
    const originalError = console.error;
    console.log = (...args: unknown[]) => {
      logs.push(args.map(String).join(" "));
    };
    console.error = (...args: unknown[]) => {
      logs.push(args.map(String).join(" "));
    };
    try {
      const readerToken = await redeemLector(stack.base, "Salón");
      const me = await fetch(`${stack.base}/v1/me`, { headers: lectorHeaders(readerToken) });
      const { deviceId } = await me.json() as { deviceId: string };
      const hashes = tokenHashesInDb(stack.authDbPath);

      const renamed = await fetch(`${stack.base}/v1/devices/${deviceId}`, {
        method: "PATCH",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({ name: "  Cocina  " }),
      });
      assert.equal(renamed.status, 200);
      const renamedBody = await renamed.json() as { device: Record<string, unknown> };
      assert.equal(renamedBody.device.name, "Cocina");
      assert.equal(renamedBody.device.role, "lector");
      assert.equal(renamedBody.device.id, deviceId);
      assertNoDeviceSecrets(renamedBody, readerToken, hashes);

      const promoted = await fetch(`${stack.base}/v1/devices/${deviceId}`, {
        method: "PATCH",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({ role: "admin" }),
      });
      assert.equal(promoted.status, 200);
      const promotedBody = await promoted.json() as { device: { role: string } };
      assert.equal(promotedBody.device.role, "admin");
      assertNoDeviceSecrets(promotedBody, readerToken, hashes);

      const asAdmin = await fetch(`${stack.base}/v1/me`, { headers: lectorHeaders(readerToken) });
      assert.equal(asAdmin.status, 200);
      assert.deepEqual(await asAdmin.json(), { role: "admin", deviceId });

      await stack.shutdown();
      const config = loadConfig({
        BOOTLEAGUE_TOKEN: TOKEN,
        ACE_BASE: stack.mock.url,
        CATALOG_PATH: stack.catalogPath,
        BOOTLEAGUE_AUTH_DB: stack.authDbPath,
        SESSION_TTL_MS: "300000",
        NODE_ENV: "test",
      }, stack.clock);
      const server2 = createApp(config);
      await new Promise<void>((resolve) => server2.listen(0, "127.0.0.1", resolve));
      const port = (server2.address() as import("node:net").AddressInfo).port;
      const base2 = `http://127.0.0.1:${port}`;
      try {
        const listRes = await fetch(`${base2}/v1/devices`, { headers: headers() });
        assert.equal(listRes.status, 200);
        const listBody = await listRes.json() as { devices: Array<{ id: string; name: string; role: string }> };
        const stored = listBody.devices.find((device) => device.id === deviceId);
        assert.equal(stored?.name, "Cocina");
        assert.equal(stored?.role, "admin");
        assertNoDeviceSecrets(listBody, readerToken, hashes);
      } finally {
        await server2.shutdown();
      }

      const joinedLogs = logs.join("\n");
      assert.equal(joinedLogs.includes(readerToken), false);
      assert.equal(joinedLogs.includes(TOKEN), false);
      for (const hash of hashes) {
        assert.equal(joinedLogs.includes(hash), false);
      }
    } finally {
      console.log = originalLog;
      console.error = originalError;
      await stack.close();
    }
  });

  it("cubre 401, 403, 400, 404, maestro y auto-bloqueo del último admin", async () => {
    const stack = await startStack();
    try {
      const readerToken = await redeemLector(stack.base, "Salón");
      const otherToken = await redeemLector(stack.base, "Cocina");
      const me = await fetch(`${stack.base}/v1/me`, { headers: lectorHeaders(readerToken) });
      const { deviceId } = await me.json() as { deviceId: string };
      const otherMe = await fetch(`${stack.base}/v1/me`, { headers: lectorHeaders(otherToken) });
      const otherId = (await otherMe.json() as { deviceId: string }).deviceId;
      const jsonHeaders = { "content-type": "application/json" };

      const noAuth = await fetch(`${stack.base}/v1/devices/${deviceId}`, {
        method: "PATCH",
        headers: jsonHeaders,
        body: JSON.stringify({ name: "X" }),
      });
      assert.equal(noAuth.status, 401);

      const lectorDenied = await fetch(`${stack.base}/v1/devices/${deviceId}`, {
        method: "PATCH",
        headers: lectorHeaders(readerToken, jsonHeaders),
        body: JSON.stringify({ name: "X" }),
      });
      assert.equal(lectorDenied.status, 403);

      for (const body of [
        {},
        { name: "" },
        { name: "   " },
        { name: "a".repeat(81) },
        { name: 12 },
        { role: "owner" },
        { role: "ADMIN" },
      ]) {
        const bad = await fetch(`${stack.base}/v1/devices/${deviceId}`, {
          method: "PATCH",
          headers: headers(jsonHeaders),
          body: JSON.stringify(body),
        });
        assert.equal(bad.status, 400, JSON.stringify(body));
      }

      const missing = await fetch(`${stack.base}/v1/devices/11111111-1111-4111-8111-111111111111`, {
        method: "PATCH",
        headers: headers(jsonHeaders),
        body: JSON.stringify({ name: "Nadie" }),
      });
      assert.equal(missing.status, 404);

      const master = await fetch(`${stack.base}/v1/devices/master`, {
        method: "PATCH",
        headers: headers(jsonHeaders),
        body: JSON.stringify({ name: "Maestro" }),
      });
      assert.equal(master.status, 400);

      const revoke = await fetch(`${stack.base}/v1/devices/${otherId}`, {
        method: "DELETE",
        headers: headers(),
      });
      assert.equal(revoke.status, 200);
      const revokedPatch = await fetch(`${stack.base}/v1/devices/${otherId}`, {
        method: "PATCH",
        headers: headers(jsonHeaders),
        body: JSON.stringify({ name: "Revocado" }),
      });
      assert.equal(revokedPatch.status, 404);

      const promote = await fetch(`${stack.base}/v1/devices/${deviceId}`, {
        method: "PATCH",
        headers: headers(jsonHeaders),
        body: JSON.stringify({ role: "admin" }),
      });
      assert.equal(promote.status, 200);

      const selfDemote = await fetch(`${stack.base}/v1/devices/${deviceId}`, {
        method: "PATCH",
        headers: lectorHeaders(readerToken, jsonHeaders),
        body: JSON.stringify({ role: "lector" }),
      });
      assert.equal(selfDemote.status, 409);
      const stillAdmin = await fetch(`${stack.base}/v1/me`, { headers: lectorHeaders(readerToken) });
      assert.equal((await stillAdmin.json() as { role: string }).role, "admin");

      const masterDemote = await fetch(`${stack.base}/v1/devices/${deviceId}`, {
        method: "PATCH",
        headers: headers(jsonHeaders),
        body: JSON.stringify({ role: "lector" }),
      });
      assert.equal(masterDemote.status, 200);
      const afterMasterDemote = await fetch(`${stack.base}/v1/me`, { headers: lectorHeaders(readerToken) });
      assert.equal((await afterMasterDemote.json() as { role: string }).role, "lector");
    } finally {
      await stack.close();
    }
  });

  it("un admin puede degradarse si queda otro admin y la respuesta refleja SQLite", async () => {
    const stack = await startStack();
    try {
      const tokenA = await redeemLector(stack.base, "A");
      const tokenB = await redeemLector(stack.base, "B");
      const idA = (await (await fetch(`${stack.base}/v1/me`, { headers: lectorHeaders(tokenA) })).json() as { deviceId: string }).deviceId;
      const idB = (await (await fetch(`${stack.base}/v1/me`, { headers: lectorHeaders(tokenB) })).json() as { deviceId: string }).deviceId;
      const jsonHeaders = { "content-type": "application/json" };

      assert.equal((await fetch(`${stack.base}/v1/devices/${idA}`, {
        method: "PATCH",
        headers: headers(jsonHeaders),
        body: JSON.stringify({ role: "admin" }),
      })).status, 200);
      assert.equal((await fetch(`${stack.base}/v1/devices/${idB}`, {
        method: "PATCH",
        headers: headers(jsonHeaders),
        body: JSON.stringify({ role: "admin" }),
      })).status, 200);

      const selfDemote = await fetch(`${stack.base}/v1/devices/${idA}`, {
        method: "PATCH",
        headers: lectorHeaders(tokenA, jsonHeaders),
        body: JSON.stringify({ role: "lector", name: "A lector" }),
      });
      assert.equal(selfDemote.status, 200);
      const body = await selfDemote.json() as { device: { id: string; name: string; role: string } };
      assert.equal(body.device.id, idA);
      assert.equal(body.device.name, "A lector");
      assert.equal(body.device.role, "lector");

      const db = new DatabaseSync(stack.authDbPath, { readOnly: true });
      try {
        const row = db.prepare("SELECT name, role FROM devices WHERE id = ?").get(idA) as { name: string; role: string };
        assert.equal(row.name, "A lector");
        assert.equal(row.role, "lector");
      } finally {
        db.close();
      }

      const me = await fetch(`${stack.base}/v1/me`, { headers: lectorHeaders(tokenA) });
      assert.deepEqual(await me.json(), { role: "lector", deviceId: idA });
    } finally {
      await stack.close();
    }
  });
});

function assertNoDeviceSecrets(
  payload: unknown,
  token: string,
  hashes: string[],
): void {
  const text = JSON.stringify(payload);
  assert.equal(text.includes(token), false);
  assert.equal(text.includes(TOKEN), false);
  assert.equal(text.includes("token_hash"), false);
  assert.equal(text.includes("tokenHash"), false);
  for (const hash of hashes) {
    assert.equal(text.includes(hash), false);
  }
}