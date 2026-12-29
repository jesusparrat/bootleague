import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import { manualClock } from "../src/clock.ts";
import { loadConfig } from "../src/config.ts";
import { createHealthReportThrottle } from "../src/healthReportThrottle.ts";
import { createApp } from "../src/server.ts";
import { ace, createLectorDeviceViaDeviceFlow, headers, startStack, TOKEN } from "./stack.ts";

describe("endurecimiento del gateway (A2, A3, pairing)", () => {
  it("ignora at del cliente y limita informes por dispositivo y fuente", async () => {
    const stack = await startStack({ healthReportThrottleMs: 10_000 });
    try {
      const created = await fetch(`${stack.base}/v1/channels`, {
        method: "POST",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({ name: "Canal", acestreamId: ace("a") }),
      });
      const channel = await created.json() as { source: { id: string } };
      const sourceId = channel.source.id;
      const h = headers({ "content-type": "application/json" });

      const future = await fetch(`${stack.base}/v1/sources/${sourceId}/health`, {
        method: "POST",
        headers: h,
        body: JSON.stringify({ ok: true, at: "2099-01-01T00:00:00.000Z" }),
      });
      assert.equal(future.status, 200);
      const futureBody = await future.json() as { source: { health: { lastOkAt: string } } };
      assert.equal(futureBody.source.health.lastOkAt, new Date(stack.clock.now()).toISOString());

      await stack.clock.advance(11_000);
      const past = await fetch(`${stack.base}/v1/sources/${sourceId}/health`, {
        method: "POST",
        headers: h,
        body: JSON.stringify({ ok: true, at: "2000-01-01T00:00:00.000Z" }),
      });
      assert.equal(past.status, 200);
      const pastBody = await past.json() as { source: { health: { lastOkAt: string } } };
      assert.equal(pastBody.source.health.lastOkAt, new Date(stack.clock.now()).toISOString());

      const rapid = await fetch(`${stack.base}/v1/sources/${sourceId}/health`, {
        method: "POST",
        headers: h,
        body: JSON.stringify({ ok: true }),
      });
      assert.equal(rapid.status, 429);
      assert.equal(rapid.headers.get("retry-after"), "10");

      const readerToken = await redeemReader(stack.base);
      const readerRes = await fetch(`${stack.base}/v1/sources/${sourceId}/health`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${readerToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ ok: true }),
      });
      assert.equal(readerRes.status, 200);

      const otherSource = await fetch(`${stack.base}/v1/channels`, {
        method: "POST",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({ name: "Otro", acestreamId: ace("b") }),
      });
      const ch2 = await otherSource.json() as { source: { id: string } };
      const other = await fetch(`${stack.base}/v1/sources/${ch2.source.id}/health`, {
        method: "POST",
        headers: h,
        body: JSON.stringify({ ok: true }),
      });
      assert.equal(other.status, 200);
    } finally {
      await stack.close();
    }
  });

  it("createHealthReportThrottle independiza claves distintas", () => {
    const clock = manualClock(0);
    const throttle = createHealthReportThrottle({ clock, windowMs: 10_000 });
    assert.equal(throttle.tryConsume("d1", "s1").ok, true);
    assert.equal(throttle.tryConsume("d1", "s1").ok, false);
    assert.equal(throttle.tryConsume("d2", "s1").ok, true);
    assert.equal(throttle.tryConsume("d1", "s2").ok, true);
  });

  it("POST /v1/pairing y POST /v1/pairing/redeem devuelven 410 retirado en el listener privado", async () => {
    const stack = await startStack();
    try {
      const issued = await fetch(`${stack.base}/v1/pairing`, { method: "POST", headers: headers() });
      assert.equal(issued.status, 410);
      assert.equal((await issued.json() as { code: string }).code, "legacy_pairing_retired");

      const redeemed = await fetch(`${stack.base}/v1/pairing/redeem`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code: "123456" }),
      });
      assert.equal(redeemed.status, 410);
      assert.equal((await redeemed.json() as { code: string }).code, "legacy_pairing_retired");
    } finally {
      await stack.close();
    }
  });

  it("shutdown drena POST /v1/device-flow/start con cuerpo lento antes de cerrar SQLite", async () => {
    const clock = manualClock(1_000_000);
    const dir = await mkdtemp(path.join(tmpdir(), "bootleague-shutdown-"));
    const catalogPath = path.join(dir, "catalog.json");
    const authDbPath = path.join(dir, "auth.db");
    const config = loadConfig({
      BOOTLEAGUE_TOKEN: TOKEN,
      ACE_BASE: "http://127.0.0.1:9",
      CATALOG_PATH: catalogPath,
      BOOTLEAGUE_AUTH_DB: authDbPath,
      NODE_ENV: "test",
    }, clock);
    const app = createApp(config);
    await new Promise<void>((resolve) => app.listen(0, "127.0.0.1", resolve));
    const port = (app.address() as AddressInfo).port;

    const slowBody = JSON.stringify({ deviceName: "TV Shutdown Drain" });
    const startDone = new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = httpRequest(
        {
          hostname: "127.0.0.1",
          port,
          path: "/v1/device-flow/start",
          method: "POST",
          headers: {
            "content-type": "application/json",
            "content-length": Buffer.byteLength(slowBody),
          },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk) => chunks.push(chunk as Buffer));
          res.on("end", () => {
            resolve({
              status: res.statusCode ?? 0,
              body: Buffer.concat(chunks).toString("utf8"),
            });
          });
        },
      );
      req.on("error", reject);
      req.write(slowBody.slice(0, 8));
      setTimeout(() => {
        req.write(slowBody.slice(8));
        req.end();
      }, 50);
    });

    await new Promise((r) => setTimeout(r, 10));
    const shutdownDone = app.shutdown();
    const startResult = await startDone;
    await shutdownDone;

    assert.equal(startResult.status, 201);
    assert.match(startResult.body, /"userCode"/);
    const db = new DatabaseSync(authDbPath, { readOnly: true });
    db.close();
    await rm(dir, { recursive: true, force: true });
  });
});

async function redeemReader(base: string): Promise<string> {
  return (await createLectorDeviceViaDeviceFlow(base, "Lector")).token;
}