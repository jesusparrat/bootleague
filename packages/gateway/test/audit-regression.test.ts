import assert from "node:assert/strict";
import { existsSync, statSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import type { IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { createAuthStore } from "../src/authStore.ts";
import { manualClock } from "../src/clock.ts";
import { loadConfig } from "../src/config.ts";
import { canonicalPairingHost, pairingOriginAllowed } from "../src/cors.ts";
import type { Engine, PlaybackHandle } from "../src/engine.ts";
import { createSessions } from "../src/sessions.ts";
import { ace, headers, startStack } from "./stack.ts";

const TOKEN_ENV = { BOOTLEAGUE_TOKEN: "x" };

describe("límites de SESSION_VIEWER_GRACE_MS y SESSION_TTL_MS", () => {
  it("acepta 0, 45000 y 2147483647 en SESSION_VIEWER_GRACE_MS", () => {
    assert.equal(loadConfig({ ...TOKEN_ENV, SESSION_VIEWER_GRACE_MS: "0" }).viewerGraceMs, 0);
    assert.equal(loadConfig({ ...TOKEN_ENV, SESSION_VIEWER_GRACE_MS: "45000" }).viewerGraceMs, 45_000);
    assert.equal(
      loadConfig({ ...TOKEN_ENV, SESSION_VIEWER_GRACE_MS: "2147483647" }).viewerGraceMs,
      2_147_483_647,
    );
  });

  it("rechaza -1, 1.5, 2147483648 y 1e30 en SESSION_VIEWER_GRACE_MS", () => {
    for (const value of ["-1", "1.5", "2147483648", "1e30"]) {
      assert.throws(
        () => loadConfig({ ...TOKEN_ENV, SESSION_VIEWER_GRACE_MS: value }),
        /Límite numérico no válido/,
      );
    }
  });

  it("rechaza SESSION_TTL_MS=2147483648", () => {
    assert.throws(
      () => loadConfig({ ...TOKEN_ENV, SESSION_TTL_MS: "2147483648" }),
      /Límite numérico no válido/,
    );
  });
});

describe("touch() durante la gracia de espectadores", () => {
  it("no cancela ni alarga el temporizador y la sesión para al expirar la gracia", async () => {
    const clock = manualClock(1_000_000);
    let engineStops = 0;
    const engine: Engine = {
      async open(aceId) {
        return makeHandle(aceId);
      },
      async stop() {
        engineStops += 1;
      },
      async stat() {
        return { ok: false, reason: "no_stat_url" };
      },
      async fetch() {
        throw new Error("no usado");
      },
      async probe() {
        return { ok: true, version: "test" };
      },
    };
    const graceMs = 5_000;
    const sessions = createSessions({
      engine,
      clock,
      maxSessions: 2,
      maxViewers: 5,
      ttlMs: 60_000,
      viewerGraceMs: graceMs,
    });
    try {
      const opened = await sessions.open(ace("a"));
      await sessions.release(opened.sessionId, opened.playbackId);
      const duringGrace = sessions.get(opened.sessionId);
      assert.ok(duringGrace);
      assert.equal(duringGrace.viewers.size, 0);
      const expiresAt = duringGrace.expiresAt;

      await clock.advance(1_000);
      const touched = sessions.touch(opened.sessionId);
      assert.ok(touched);
      assert.equal(touched.viewers.size, 0);
      assert.equal(touched.expiresAt, expiresAt);
      assert.equal(sessions.stats().activeSessions, 1);
      assert.equal(engineStops, 0);

      await clock.advance(graceMs - 1_000 - 1);
      assert.equal(sessions.stats().activeSessions, 1);
      await clock.advance(2);
      assert.equal(sessions.stats().activeSessions, 0);
      assert.equal(engineStops, 1);
      assert.equal(sessions.touch(opened.sessionId), null);
    } finally {
      await sessions.dispose();
    }
  });
});

describe("permisos POSIX de auth.db", () => {
  it("deja auth.db y sidecars WAL en modo 600", { skip: process.platform === "win32" }, async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "bootleague-auth-"));
    const dbPath = path.join(dir, "auth.db");
    const store = createAuthStore({ dbPath, clock: manualClock() });
    try {
      const secret = store.getHmacSecret();
      assert.equal(secret.length, 32);
      assert.equal(statSync(dbPath).mode & 0o777, 0o600);
      for (const sidecar of [`${dbPath}-wal`, `${dbPath}-shm`]) {
        if (!existsSync(sidecar)) continue;
        assert.equal(statSync(sidecar).mode & 0o777, 0o600);
      }
    } finally {
      store.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("Host y Origin IPv6 en pairing", () => {
  it("canonicalPairingHost trata corchetes y puertos por defecto", () => {
    assert.equal(canonicalPairingHost("http:", "[::1]:8080"), "[::1]:8080");
    assert.equal(canonicalPairingHost("http:", "[::1]:9090"), "[::1]:9090");
    assert.equal(canonicalPairingHost("http:", "[::1]"), "[::1]");
    assert.equal(canonicalPairingHost("http:", "[::1]:80"), "[::1]");
    assert.equal(canonicalPairingHost("https:", "[::1]"), "[::1]");
    assert.equal(canonicalPairingHost("https:", "[::1]:443"), "[::1]");
  });

  it("pairingOriginAllowed acepta el mismo host IPv6 y rechaza otro puerto", () => {
    assert.equal(pairingOriginAllowed(fakeReq("[::1]:8080", "http://[::1]:8080"), []), true);
    assert.equal(pairingOriginAllowed(fakeReq("[::1]:8080", "http://[::1]:9090"), []), false);
    assert.equal(pairingOriginAllowed(fakeReq("[::1]:80", "http://[::1]"), []), true);
    assert.equal(pairingOriginAllowed(fakeReq("[::1]", "http://[::1]:80"), []), true);
    assert.equal(pairingOriginAllowed(fakeReq("[::1]:443", "https://[::1]"), []), true);
    assert.equal(pairingOriginAllowed(fakeReq("[::1]", "https://[::1]:443"), []), true);
  });

  it("POST /v1/pairing/redeem con IPv6: mismo puerto ok, puerto distinto 403, :80 y :443 equivalentes", async () => {
    const stack = await startStack();
    try {
      const listenPort = Number(new URL(stack.base).port);

      const same = await redeemWithHost(stack.base, listenPort, {
        host: "[::1]:8080",
        origin: "http://[::1]:8080",
      });
      assert.equal(same.status, 201);

      const otherPort = await redeemWithHost(stack.base, listenPort, {
        host: "[::1]:8080",
        origin: "http://[::1]:9090",
      });
      assert.equal(otherPort.status, 403);

      const defaultHttp = await redeemWithHost(stack.base, listenPort, {
        host: "[::1]:80",
        origin: "http://[::1]",
      });
      assert.equal(defaultHttp.status, 201);

      const defaultHttps = await redeemWithHost(stack.base, listenPort, {
        host: "[::1]:443",
        origin: "https://[::1]",
      });
      assert.equal(defaultHttps.status, 201);
    } finally {
      await stack.close();
    }
  });
});

function fakeReq(host: string, origin: string): IncomingMessage {
  return { headers: { host, origin } } as IncomingMessage;
}

function makeHandle(aceId: string): PlaybackHandle {
  return {
    aceId,
    infohash: aceId,
    playbackPath: `/ace/m/${aceId}/tok.m3u8`,
    commandPath: `/ace/cmd/${aceId}/tok`,
    statPath: `/ace/stat/${aceId}/tok`,
  };
}

async function redeemWithHost(
  base: string,
  listenPort: number,
  opts: { host: string; origin: string },
): Promise<{ status: number }> {
  const issuedRes = await fetch(`${base}/v1/pairing`, { method: "POST", headers: headers() });
  assert.equal(issuedRes.status, 201);
  const issued = await issuedRes.json() as { code: string };
  const body = JSON.stringify({ code: issued.code });
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        hostname: "127.0.0.1",
        port: listenPort,
        path: "/v1/pairing/redeem",
        method: "POST",
        headers: {
          host: opts.host,
          origin: opts.origin,
          "content-type": "application/json",
          "content-length": Buffer.byteLength(body),
        },
      },
      (res) => {
        res.resume();
        res.on("end", () => resolve({ status: res.statusCode ?? 0 }));
      },
    );
    req.on("error", reject);
    req.end(body);
  });
}
