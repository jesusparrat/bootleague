import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { manualClock } from "../src/clock.ts";
import type { Engine, PlaybackHandle } from "../src/engine.ts";
import { HttpError } from "../src/errors.ts";
import { createSessions, STOP_RETRY_DELAYS_MS } from "../src/sessions.ts";
import { ace, headers, openSession, startStack, stats } from "./stack.ts";

describe("iptv-player#1", () => {
  it("cambio rápido: cinco canales seguidos dejan una sola sesión y paran el anterior", async () => {
    const stack = await startStack();
    try {
      const ids = ["a", "b", "c", "d", "e"].map(ace);
      const started = Date.now();
      let active: { sessionId: string; playbackId: string } | undefined;
      for (const id of ids) {
        if (active) {
          const released: Response = await fetch(
            `${stack.base}/v1/sessions/${active.sessionId}/viewers/${active.playbackId}`,
            { method: "DELETE", headers: headers() },
          );
          assert.equal(released.status, 200);
        }
        const opened = await openSession(stack.base, id);
        assert.equal(opened.response.status, 201);
        assert.equal(opened.body.manifestUrl.startsWith("/v1/hls/"), true);
        assert.equal(JSON.stringify(opened.body).includes(stack.mock.url), false);
        active = { sessionId: opened.body.sessionId, playbackId: opened.body.playbackId };
      }
      assert.ok(Date.now() - started < 10_000);
      const body = await stats(stack.base);
      assert.equal(body.activeSessions, 1);
      assert.equal(body.sessions[0]?.aceId, ids[4]!.slice(0, 6));
      const snap = stack.mock.snapshot();
      assert.deepEqual(snap.active, [ids[4]]);
      assert.equal(snap.stops.length, 4);
      assert.equal(snap.opens.every((item) => item.useApiStop), true);
    } finally {
      await stack.close();
    }
  });

  it("fan-out: dos espectadores comparten un arranque del motor", async () => {
    const stack = await startStack();
    try {
      const id = ace("a");
      const first = await openSession(stack.base, id);
      const second = await openSession(stack.base, id);
      assert.equal(first.body.sessionId, second.body.sessionId);
      assert.notEqual(first.body.playbackId, second.body.playbackId);
      const body = await stats(stack.base);
      assert.equal(body.activeSessions, 1);
      assert.equal(body.sessions[0]?.viewers, 2);
      assert.equal(stack.mock.snapshot().opens.length, 1);
      const released = await fetch(
        `${stack.base}/v1/sessions/${first.body.sessionId}/viewers/${first.body.playbackId}`,
        { method: "DELETE", headers: headers() },
      );
      assert.equal(released.status, 200);
      assert.equal(stack.mock.snapshot().active.length, 1);
      await fetch(
        `${stack.base}/v1/sessions/${second.body.sessionId}/viewers/${second.body.playbackId}`,
        { method: "DELETE", headers: headers() },
      );
      assert.equal(stack.mock.snapshot().stops.length, 1);
      assert.equal((await stats(stack.base)).activeSessions, 0);
    } finally {
      await stack.close();
    }
  });

  it("tres canales distintos conviven y el cuarto por encima del límite no", async () => {
    const stack = await startStack({ maxSessions: 3 });
    try {
      const ids = ["a", "b", "c"].map(ace);
      for (const id of ids) {
        const opened = await openSession(stack.base, id);
        assert.equal(opened.response.status, 201);
      }
      const body = await stats(stack.base);
      assert.equal(body.activeSessions, 3);
      assert.equal(stack.mock.snapshot().active.length, 3);
      const denied = await openSession(stack.base, ace("d"));
      assert.equal(denied.response.status, 503);
      assert.equal((denied.body as { code?: string }).code, "p2p_capacity");
      assert.equal(stack.mock.snapshot().opens.length, 3);
    } finally {
      await stack.close();
    }
  });

  it("el ttl para la sesión inactiva y un segmento lo aplaza", async () => {
    const ttl = 1_000;
    const stack = await startStack({ ttlMs: ttl });
    try {
      const id = ace("a");
      const opened = await openSession(stack.base, id);
      await stack.clock.advance(ttl - 1);
      assert.equal((await stats(stack.base)).activeSessions, 1);
      const manifest = await fetch(`${stack.base}${opened.body.manifestUrl}`, { headers: headers() });
      assert.equal(manifest.status, 200);
      const text = await manifest.text();
      assert.equal(text.includes("#EXTM3U"), true);
      assert.equal(text.includes(stack.mock.url), false);
      assert.equal(text.includes("/v1/hls/"), true);
      await stack.clock.advance(ttl - 1);
      assert.equal((await stats(stack.base)).activeSessions, 1);
      await stack.clock.advance(2);
      assert.equal((await stats(stack.base)).activeSessions, 0);
      assert.equal(stack.mock.snapshot().stops.length, 1);
      assert.equal(stack.mock.snapshot().active.length, 0);
    } finally {
      await stack.close();
    }
  });

  it("el manifiesto que aún no es m3u responde 503 y luego el vídeo", async () => {
    const stack = await startStack();
    try {
      const opened = await openSession(stack.base, ace("1"));
      assert.equal(opened.response.status, 201);
      const first = await fetch(`${stack.base}${opened.body.manifestUrl}`, { headers: headers() });
      assert.equal(first.status, 503);
      assert.equal(first.headers.get("retry-after"), "1");
      assert.equal(first.headers.get("x-bootleague-upstream-reason"), "manifest_not_ready");
      await fetch(`${stack.base}${opened.body.manifestUrl}`, { headers: headers() });
      const third = await fetch(`${stack.base}${opened.body.manifestUrl}`, { headers: headers() });
      assert.equal(third.status, 200);
      const playlist = await third.text();
      const media = playlist.split("\n").find((line) => line.startsWith("/v1/hls/"));
      assert.ok(media);
      const segment = await fetch(`${stack.base}${media}`, { headers: headers() });
      assert.equal(segment.status, 200);
      const bytes = new Uint8Array(await segment.arrayBuffer());
      assert.equal(bytes[0], 0x47);
    } finally {
      await stack.close();
    }
  });
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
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

describe("concurrencia H2 en sessions", () => {
  it("un open() lento en canal B no bloquea touch() de canal A ni open() de canal C", async () => {
    const clock = manualClock(1_000_000);
    const slowOpenB = deferred<PlaybackHandle>();
    const engine: Engine = {
      async open(aceId) {
        if (aceId === ace("b")) return slowOpenB.promise;
        return makeHandle(aceId);
      },
      async stop() {},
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
    const sessions = createSessions({ engine, clock, maxSessions: 3, maxViewers: 5, ttlMs: 10_000 });
    try {
      const sessA = await sessions.open(ace("a"));
      const pendingB = sessions.open(ace("b"));

      await clock.advance(4_000);
      const touchedA = sessions.touch(sessA.sessionId);
      assert.ok(touchedA);
      assert.equal(touchedA.expiresAt, 1_014_000);

      const sessC = await sessions.open(ace("c"));
      assert.ok(sessC.sessionId);
      assert.equal(sessions.stats().activeSessions, 2);

      slowOpenB.resolve(makeHandle(ace("b")));
      const sessB = await pendingB;
      assert.ok(sessB.sessionId);
      assert.equal(sessions.stats().activeSessions, 3);
    } finally {
      await sessions.dispose();
    }
  });

  it("open() concurrentes de canales distintos respetan MAX_P2P_SESSIONS", async () => {
    const clock = manualClock(1_000_000);
    const gates = new Map<string, ReturnType<typeof deferred<PlaybackHandle>>>();
    const openedInEngine: string[] = [];
    const engine: Engine = {
      async open(aceId) {
        openedInEngine.push(aceId);
        const gate = deferred<PlaybackHandle>();
        gates.set(aceId, gate);
        return gate.promise;
      },
      async stop() {},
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
    const sessions = createSessions({ engine, clock, maxSessions: 2, maxViewers: 5, ttlMs: 10_000 });
    try {
      const pA = sessions.open(ace("a"));
      const pB = sessions.open(ace("b"));
      const pC = sessions.open(ace("c"));

      await assert.rejects(
        () => pC,
        (error: unknown) => error instanceof HttpError && error.status === 503,
      );
      assert.deepEqual(openedInEngine, [ace("a"), ace("b")]);

      gates.get(ace("a"))?.resolve(makeHandle(ace("a")));
      gates.get(ace("b"))?.resolve(makeHandle(ace("b")));
      const [resA, resB] = await Promise.all([pA, pB]);
      assert.ok(resA.sessionId);
      assert.ok(resB.sessionId);
      assert.equal(sessions.stats().activeSessions, 2);
    } finally {
      await sessions.dispose();
    }
  });

  it("open() concurrentes del mismo aceId hacen fan-out sin duplicar llamada al motor", async () => {
    const clock = manualClock(1_000_000);
    const gate = deferred<PlaybackHandle>();
    let engineOpens = 0;
    const engine: Engine = {
      async open() {
        engineOpens += 1;
        return gate.promise;
      },
      async stop() {},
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
    const sessions = createSessions({ engine, clock, maxSessions: 2, maxViewers: 5, ttlMs: 10_000 });
    try {
      const p1 = sessions.open(ace("a"));
      const p2 = sessions.open(ace("a"));
      gate.resolve(makeHandle(ace("a")));
      const [r1, r2] = await Promise.all([p1, p2]);
      assert.equal(engineOpens, 1);
      assert.equal(r1.sessionId, r2.sessionId);
      assert.notEqual(r1.playbackId, r2.playbackId);
      assert.equal(sessions.stats().sessions[0]?.viewers, 2);
    } finally {
      await sessions.dispose();
    }
  });

  it("fallo de engine.stop() no reañade el espectador y retiene la plaza hasta reconciliar", async () => {
    const clock = manualClock(1_000_000);
    let stopShouldFail = true;
    const engine: Engine = {
      async open(aceId) {
        return makeHandle(aceId);
      },
      async stop() {
        if (stopShouldFail) throw new HttpError(502, "El motor ha fallado al parar.");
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
      maxSessions: 1,
      maxViewers: 5,
      ttlMs: 10_000,
      viewerGraceMs: 0,
    });
    try {
      const first = await sessions.open(ace("a"));
      await sessions.release(first.sessionId, first.playbackId);
      assert.equal(sessions.touch(first.sessionId), null);

      await assert.rejects(
        () => sessions.release(first.sessionId, first.playbackId),
        (error: unknown) => error instanceof HttpError && error.status === 404,
      );

      await assert.rejects(
        () => sessions.open(ace("b")),
        (error: unknown) =>
          error instanceof HttpError && error.status === 503 && error.code === "p2p_capacity",
      );
      assert.equal(sessions.stats().activeSessions, 1);

      stopShouldFail = false;
      await clock.advance(STOP_RETRY_DELAYS_MS[0]);
      const next = await sessions.open(ace("b"));
      assert.ok(next.sessionId);
      assert.equal(sessions.stats().activeSessions, 1);
    } finally {
      await sessions.dispose();
    }
  });

  it("mantiene la sesión en gracia tras soltar el último espectador y reutiliza al volver", async () => {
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
      const first = await sessions.open(ace("a"));
      await sessions.release(first.sessionId, first.playbackId);
      assert.equal(sessions.stats().activeSessions, 1);
      assert.equal(engineStops, 0);

      const second = await sessions.open(ace("a"));
      assert.equal(second.sessionId, first.sessionId);
      assert.equal(engineStops, 0);

      await sessions.release(second.sessionId, second.playbackId);
      assert.equal(engineStops, 0);
      await clock.advance(graceMs - 1);
      assert.equal(sessions.stats().activeSessions, 1);
      await clock.advance(2);
      assert.equal(sessions.stats().activeSessions, 0);
      assert.equal(engineStops, 1);
    } finally {
      await sessions.dispose();
    }
  });

  it("dispose() para sesiones en paralelo y rechaza nuevos open() con 503", async () => {
    const clock = manualClock(1_000_000);
    const stopA = deferred<void>();
    const stopB = deferred<void>();
    const startedStops: string[] = [];
    const engine: Engine = {
      async open(aceId) {
        return makeHandle(aceId);
      },
      async stop(handle) {
        startedStops.push(handle.aceId);
        if (handle.aceId === ace("a")) return stopA.promise;
        return stopB.promise;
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
    const sessions = createSessions({ engine, clock, maxSessions: 3, maxViewers: 5, ttlMs: 10_000 });
    await sessions.open(ace("a"));
    await sessions.open(ace("b"));

    const disposing = sessions.dispose();
    assert.throws(
      () => sessions.open(ace("c")),
      (error: unknown) => error instanceof HttpError && error.status === 503,
    );

    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.deepEqual(startedStops.sort(), [ace("a"), ace("b")].sort());

    stopA.resolve();
    stopB.resolve();
    await disposing;
    assert.equal(sessions.stats().activeSessions, 0);
  });
});
