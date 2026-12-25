import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { manualClock } from "../src/clock.ts";
import { loadConfig } from "../src/config.ts";
import type { Engine, PlaybackHandle } from "../src/engine.ts";
import { HttpError } from "../src/errors.ts";
import { createSessions } from "../src/sessions.ts";
import { ace, headers, startStack, TOKEN } from "./stack.ts";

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

function bearer(token: string, extra: Record<string, string> = {}): Record<string, string> {
  return { authorization: `Bearer ${token}`, ...extra };
}

async function addCatalogChannel(base: string, aceId: string, name: string): Promise<void> {
  const created = await fetch(`${base}/v1/channels`, {
    method: "POST",
    headers: headers({ "content-type": "application/json" }),
    body: JSON.stringify({ name, acestreamId: aceId }),
  });
  assert.equal(created.status, 201);
}

async function openAs(base: string, token: string, aceId: string) {
  const response = await fetch(`${base}/v1/sessions`, {
    method: "POST",
    headers: bearer(token, { "content-type": "application/json" }),
    body: JSON.stringify({ aceId }),
  });
  const body = await response.json() as {
    sessionId: string;
    playbackId: string;
    manifestUrl: string;
    error?: string;
    code?: string;
  };
  return { response, body };
}

async function waitForManifest(base: string, manifestUrl: string, token: string): Promise<string> {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const response = await fetch(`${base}${manifestUrl}`, { headers: bearer(token) });
    if (response.status === 200) return response.text();
    assert.equal(response.status, 503);
  }
  throw new Error("el manifiesto no llegó a servirse");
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

describe("aislamiento por dispositivo, cuota y cierre", () => {
  it("valida MAX_SESSIONS_PER_DEVICE y el límite de aperturas", () => {
    const defaults = loadConfig({ BOOTLEAGUE_TOKEN: "x" });
    assert.equal(defaults.maxSessionsPerDevice, 2);
    assert.equal(defaults.sessionOpenRateLimit, 15);
    assert.equal(defaults.sessionOpenRateWindowMs, 60_000);
    assert.equal(loadConfig({ BOOTLEAGUE_TOKEN: "x", MAX_SESSIONS_PER_DEVICE: "1" }).maxSessionsPerDevice, 1);
    for (const value of ["0", "-1", "1.5"]) {
      assert.throws(
        () => loadConfig({ BOOTLEAGUE_TOKEN: "x", MAX_SESSIONS_PER_DEVICE: value }),
        /Límite numérico no válido/,
      );
      assert.throws(
        () => loadConfig({ BOOTLEAGUE_TOKEN: "x", SESSION_OPEN_RATE_LIMIT: value }),
        /Límite numérico no válido/,
      );
    }
  });

  it("un lector no lee HLS, segmentos ni stat de otro dispositivo, y stats no filtra sessionId ajenos", async () => {
    const stack = await startStack();
    try {
      const tokenA = await redeemLector(stack.base, "Salón");
      const tokenB = await redeemLector(stack.base, "Cocina");
      await addCatalogChannel(stack.base, ace("a"), "Canal A");
      await addCatalogChannel(stack.base, ace("b"), "Canal B");

      const openedA = await openAs(stack.base, tokenA, ace("a"));
      assert.equal(openedA.response.status, 201);
      const openedB = await openAs(stack.base, tokenB, ace("b"));
      assert.equal(openedB.response.status, 201);

      const playlist = await waitForManifest(stack.base, openedA.body.manifestUrl, tokenA);
      const media = playlist.split("\n").find((line) => line.startsWith("/v1/hls/"));
      assert.ok(media);

      const ownManifest = await fetch(`${stack.base}${openedA.body.manifestUrl}`, {
        headers: bearer(tokenA),
      });
      assert.equal(ownManifest.status, 200);

      for (const path of [
        openedA.body.manifestUrl,
        media,
        `/v1/sessions/${openedA.body.sessionId}/stat`,
      ]) {
        const denied = await fetch(`${stack.base}${path}`, { headers: bearer(tokenB) });
        assert.equal(denied.status, 403, path);
      }

      const cookieA = (openedA.response.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
      const cookieB = (openedB.response.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
      const cookieDenied = await fetch(`${stack.base}${openedA.body.manifestUrl}`, {
        headers: { cookie: cookieB },
      });
      assert.equal(cookieDenied.status, 403);
      const cookieOwn = await fetch(`${stack.base}${openedA.body.manifestUrl}`, {
        headers: { cookie: cookieA },
      });
      assert.equal(cookieOwn.status, 200);

      const statsB = await fetch(`${stack.base}/v1/stats`, { headers: bearer(tokenB) });
      assert.equal(statsB.status, 200);
      const statsBBody = await statsB.json() as {
        activeSessions: number;
        sessions: Array<{ sessionId: string }>;
      };
      const statsBText = JSON.stringify(statsBBody);
      assert.equal(statsBText.includes(openedA.body.sessionId), false);
      assert.equal(statsBBody.sessions.some((item) => item.sessionId === openedB.body.sessionId), true);
      assert.equal(statsBBody.activeSessions, 2);

      const statsAdmin = await fetch(`${stack.base}/v1/stats`, { headers: headers() });
      const statsAdminBody = await statsAdmin.json() as {
        sessions: Array<{ sessionId: string }>;
      };
      const adminIds = statsAdminBody.sessions.map((item) => item.sessionId);
      assert.equal(adminIds.includes(openedA.body.sessionId), true);
      assert.equal(adminIds.includes(openedB.body.sessionId), true);

      const adminManifest = await fetch(`${stack.base}${openedA.body.manifestUrl}`, { headers: headers() });
      assert.equal(adminManifest.status, 200);
      const adminStat = await fetch(`${stack.base}/v1/sessions/${openedA.body.sessionId}/stat`, {
        headers: headers(),
      });
      assert.equal(adminStat.status, 200);
    } finally {
      await stack.close();
    }
  });

  it("un lector no abre un aceId fuera del catálogo y sí reutiliza el mismo canal", async () => {
    const stack = await startStack();
    try {
      const token = await redeemLector(stack.base, "Salón");
      await addCatalogChannel(stack.base, ace("c"), "Canal C");

      const unknown = await openAs(stack.base, token, ace("d"));
      assert.equal(unknown.response.status, 403);

      const first = await openAs(stack.base, token, ace("c"));
      assert.equal(first.response.status, 201);
      const again = await openAs(stack.base, token, ace("c"));
      assert.equal(again.response.status, 201);
      assert.equal(again.body.sessionId, first.body.sessionId);
      assert.notEqual(again.body.playbackId, first.body.playbackId);
    } finally {
      await stack.close();
    }
  });

  it("la cuota por dispositivo rechaza un canal nuevo y deja hueco global a otro dispositivo", async () => {
    const stack = await startStack({ maxSessions: 5, maxSessionsPerDevice: 2 });
    try {
      const tokenA = await redeemLector(stack.base, "Salón");
      const tokenB = await redeemLector(stack.base, "Cocina");
      await addCatalogChannel(stack.base, ace("1"), "Uno");
      await addCatalogChannel(stack.base, ace("2"), "Dos");
      await addCatalogChannel(stack.base, ace("3"), "Tres");
      await addCatalogChannel(stack.base, ace("4"), "Cuatro");

      const first = await openAs(stack.base, tokenA, ace("1"));
      const second = await openAs(stack.base, tokenA, ace("2"));
      assert.equal(first.response.status, 201);
      assert.equal(second.response.status, 201);

      const denied = await openAs(stack.base, tokenA, ace("3"));
      assert.equal(denied.response.status, 429);
      assert.equal(denied.body.code, "device_session_quota");
      assert.match(denied.body.error ?? "", /límite de canales simultáneos/);

      const rejoin = await openAs(stack.base, tokenA, ace("1"));
      assert.equal(rejoin.response.status, 201);
      assert.equal(rejoin.body.sessionId, first.body.sessionId);

      const other = await openAs(stack.base, tokenB, ace("3"));
      assert.equal(other.response.status, 201);
      const admin = await openAs(stack.base, TOKEN, ace("4"));
      assert.equal(admin.response.status, 201);

      const released = await fetch(
        `${stack.base}/v1/sessions/${first.body.sessionId}/viewers/${first.body.playbackId}`,
        { method: "DELETE", headers: bearer(tokenA) },
      );
      assert.equal(released.status, 200);
      const releasedAgain = await fetch(
        `${stack.base}/v1/sessions/${rejoin.body.sessionId}/viewers/${rejoin.body.playbackId}`,
        { method: "DELETE", headers: bearer(tokenA) },
      );
      assert.equal(releasedAgain.status, 200);

      const afterRelease = await openAs(stack.base, tokenA, ace("3"));
      assert.equal(afterRelease.response.status, 201);
    } finally {
      await stack.close();
    }
  });

  it("limita las aperturas de sesión por dispositivo y se recupera al pasar la ventana", async () => {
    const stack = await startStack({ sessionOpenRateLimit: 3, sessionOpenRateWindowMs: 60_000 });
    try {
      const token = await redeemLector(stack.base, "Salón");
      await addCatalogChannel(stack.base, ace("e"), "Canal E");

      for (let i = 0; i < 3; i += 1) {
        const opened = await openAs(stack.base, token, ace("e"));
        assert.equal(opened.response.status, 201);
      }
      const limited = await openAs(stack.base, token, ace("e"));
      assert.equal(limited.response.status, 429);
      assert.equal(limited.body.code, "session_open_rate");
      assert.equal(limited.response.headers.get("retry-after") !== null, true);

      const other = await redeemLector(stack.base, "Cocina");
      const otherOpen = await openAs(stack.base, other, ace("e"));
      assert.equal(otherOpen.response.status, 201);

      await stack.clock.advance(60_000);
      const recovered = await openAs(stack.base, token, ace("e"));
      assert.equal(recovered.response.status, 201);
    } finally {
      await stack.close();
    }
  });

  it("al revocar un dispositivo se sueltan sus espectadores y la cookie deja de valer", async () => {
    const stack = await startStack();
    try {
      const token = await redeemLector(stack.base, "Salón");
      const me = await fetch(`${stack.base}/v1/me`, { headers: bearer(token) });
      const { deviceId } = await me.json() as { deviceId: string };
      await addCatalogChannel(stack.base, ace("f"), "Canal F");
      const opened = await openAs(stack.base, token, ace("f"));
      assert.equal(opened.response.status, 201);
      const cookiePair = (opened.response.headers.get("set-cookie") ?? "").split(";")[0] ?? "";

      const revoke = await fetch(`${stack.base}/v1/devices/${deviceId}`, {
        method: "DELETE",
        headers: headers(),
      });
      assert.equal(revoke.status, 200);

      const bearerDenied = await fetch(`${stack.base}${opened.body.manifestUrl}`, {
        headers: bearer(token),
      });
      assert.equal(bearerDenied.status, 401);
      const cookieDenied = await fetch(`${stack.base}${opened.body.manifestUrl}`, {
        headers: { cookie: cookiePair },
      });
      assert.equal(cookieDenied.status, 401);

      const statsAdmin = await fetch(`${stack.base}/v1/stats`, { headers: headers() });
      const body = await statsAdmin.json() as { activeSessions: number };
      assert.equal(body.activeSessions, 0);
    } finally {
      await stack.close();
    }
  });

  it("dispose() reintenta un stop transitorio y termina sin colgarse", async () => {
    const clock = manualClock(1_000_000);
    let stopCalls = 0;
    const engine: Engine = {
      async open(aceId) {
        return makeHandle(aceId);
      },
      async stop() {
        stopCalls += 1;
        if (stopCalls === 1) throw new HttpError(502, "El motor ha fallado al parar.");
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
    const sessions = createSessions({
      engine,
      clock,
      maxSessions: 2,
      maxViewers: 5,
      ttlMs: 10_000,
    });
    await sessions.open(ace("a"));
    const started = Date.now();
    await sessions.dispose();
    assert.ok(Date.now() - started < 2_000);
    assert.equal(stopCalls, 2);
    assert.equal(sessions.stats().activeSessions, 0);
  });
});
