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
import { ace, headers, startStack, TOKEN } from "./stack.ts";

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

  it("POST /v1/pairing/redeem con CORS vacío permite mismo Host y rechaza cruzado o null", async () => {
    const stack = await startStack();
    try {
      const baseUrl = new URL(stack.base);
      const port = Number(baseUrl.port) || (baseUrl.protocol === "https:" ? 443 : 80);
      const code = await issuePairingCode(stack.base);

      const cross = await fetch(`${stack.base}/v1/pairing/redeem`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "http://evil.example",
        },
        body: JSON.stringify({ code }),
      });
      assert.equal(cross.status, 403);

      const sameHost = await fetch(`${stack.base}/v1/pairing/redeem`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: `${baseUrl.protocol}//${baseUrl.host}`,
        },
        body: JSON.stringify({ code }),
      });
      assert.equal(sameHost.status, 201);

      const codeNull = await issuePairingCode(stack.base);
      const rejectedNull = await fetch(`${stack.base}/v1/pairing/redeem`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "null",
        },
        body: JSON.stringify({ code: codeNull }),
      });
      assert.equal(rejectedNull.status, 403);
      const stillValid = await fetch(`${stack.base}/v1/pairing/redeem`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: `${baseUrl.protocol}//${baseUrl.host}`,
        },
        body: JSON.stringify({ code: codeNull }),
      });
      assert.equal(stillValid.status, 201);

      const tailscaleHost = "msi.tailba89b3.ts.net";
      const codeTailscale = await issuePairingCode(stack.base);
      const tailscale = await postPairingRedeem(port, {
        host: tailscaleHost,
        origin: `https://${tailscaleHost}`,
        body: JSON.stringify({ code: codeTailscale }),
      });
      assert.equal(tailscale.status, 201);
    } finally {
      await stack.close();
    }
  });

  it("POST /v1/pairing/redeem rechaza Host con puerto distinto o dominio cruzado sin consumir el código", async () => {
    const stack = await startStack();
    try {
      const baseUrl = new URL(stack.base);
      const listenPort = Number(baseUrl.port) || (baseUrl.protocol === "https:" ? 443 : 80);

      const codeBadPort = await issuePairingCode(stack.base);
      const wrongPort = await postPairingRedeem(listenPort, {
        host: `${baseUrl.hostname}:8080`,
        origin: "http://127.0.0.1",
        body: JSON.stringify({ code: codeBadPort }),
      });
      assert.equal(wrongPort.status, 403);

      const codeEvil = await issuePairingCode(stack.base);
      const evilHost = await postPairingRedeem(listenPort, {
        host: "evil.example",
        origin: "http://127.0.0.1",
        body: JSON.stringify({ code: codeEvil }),
      });
      assert.equal(evilHost.status, 403);

      const redeemAfter = await postPairingRedeem(listenPort, {
        host: baseUrl.host,
        origin: `${baseUrl.protocol}//${baseUrl.host}`,
        body: JSON.stringify({ code: codeEvil }),
      });
      assert.equal(redeemAfter.status, 201);
    } finally {
      await stack.close();
    }
  });

  it("POST /v1/pairing/redeem valida Origin y Content-Type sin consumir el código", async () => {
    const stack = await startStack({ origins: "https://salon.casa" });
    try {
      const issuedRes = await fetch(`${stack.base}/v1/pairing`, {
        method: "POST",
        headers: headers(),
      });
      const { code } = await issuedRes.json() as { code: string };

      const denied = await fetch(`${stack.base}/v1/pairing/redeem`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://evil.example",
        },
        body: JSON.stringify({ code }),
      });
      assert.equal(denied.status, 403);

      const plain = await fetch(`${stack.base}/v1/pairing/redeem`, {
        method: "POST",
        headers: { "content-type": "text/plain" },
        body: JSON.stringify({ code }),
      });
      assert.equal(plain.status, 415);

      const allowed = await fetch(`${stack.base}/v1/pairing/redeem`, {
        method: "POST",
        headers: {
          "content-type": "application/json; charset=utf-8",
          origin: "https://salon.casa",
        },
        body: JSON.stringify({ code }),
      });
      assert.equal(allowed.status, 201);

      const noOrigin = await fetch(`${stack.base}/v1/pairing/redeem`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code: await issueCode(stack.base) }),
      });
      assert.equal(noOrigin.status, 201);
    } finally {
      await stack.close();
    }
  });

  it("shutdown drena POST /v1/pairing/redeem con cuerpo lento antes de cerrar SQLite", async () => {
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
    const base = `http://127.0.0.1:${port}`;

    const issuedRes = await fetch(`${base}/v1/pairing`, {
      method: "POST",
      headers: headers(),
    });
    const { code } = await issuedRes.json() as { code: string };

    const slowBody = JSON.stringify({ code, name: "TV" });
    const redeemDone = new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = httpRequest(
        {
          hostname: "127.0.0.1",
          port,
          path: "/v1/pairing/redeem",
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
    const redeemResult = await redeemDone;
    await shutdownDone;

    assert.equal(redeemResult.status, 201);
    assert.match(redeemResult.body, /"token"/);
    const db = new DatabaseSync(authDbPath, { readOnly: true });
    db.close();
    await rm(dir, { recursive: true, force: true });
  });
});

async function issuePairingCode(base: string): Promise<string> {
  const res = await fetch(`${base}/v1/pairing`, { method: "POST", headers: headers() });
  const body = await res.json() as { code: string };
  return body.code;
}

async function issueCode(base: string): Promise<string> {
  return issuePairingCode(base);
}

function postPairingRedeem(
  port: number,
  opts: { host: string; origin: string; body: string },
): Promise<{ status: number }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        hostname: "127.0.0.1",
        port,
        path: "/v1/pairing/redeem",
        method: "POST",
        headers: {
          host: opts.host,
          origin: opts.origin,
          "content-type": "application/json",
          "content-length": Buffer.byteLength(opts.body),
        },
      },
      (res) => {
        res.resume();
        res.on("end", () => resolve({ status: res.statusCode ?? 0 }));
      },
    );
    req.on("error", reject);
    req.end(opts.body);
  });
}

async function redeemReader(base: string): Promise<string> {
  const code = await issueCode(base);
  const res = await fetch(`${base}/v1/pairing/redeem`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code }),
  });
  assert.equal(res.status, 201);
  return (await res.json() as { token: string }).token;
}