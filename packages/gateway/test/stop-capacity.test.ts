import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { manualClock } from "../src/clock.ts";
import type { Engine, PlaybackHandle } from "../src/engine.ts";
import { HttpError } from "../src/errors.ts";
import { createSessions, STOP_RETRY_DELAYS_MS, stopRetryDelayMs } from "../src/sessions.ts";
import { ace } from "./stack.ts";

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

function makeEngine(hooks: {
  onOpen?: (aceId: string) => Promise<PlaybackHandle> | PlaybackHandle;
  onStop?: (handle: PlaybackHandle) => Promise<void> | void;
} = {}): Engine & { opens: string[]; stops: string[] } {
  const opens: string[] = [];
  const stops: string[] = [];
  return {
    opens,
    stops,
    async open(aceId) {
      opens.push(aceId);
      if (hooks.onOpen) return hooks.onOpen(aceId);
      return makeHandle(aceId);
    },
    async stop(handle) {
      stops.push(handle.aceId);
      await hooks.onStop?.(handle);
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
}

async function flush(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve));
}

async function flushUntil(predicate: () => boolean, limit = 40): Promise<void> {
  for (let i = 0; i < limit; i += 1) {
    if (predicate()) return;
    await Promise.resolve();
  }
  throw new Error("no se alcanzó el estado esperado");
}

function isCapacityError(error: unknown): boolean {
  return error instanceof HttpError && error.status === 503 && error.code === "p2p_capacity";
}

describe("capacidad P2P cuando engine.stop no confirma", () => {
  it("si engine.stop falla al desalojar, la plaza no se libera y open() devuelve p2p_capacity", async () => {
    const clock = manualClock(1_000_000);
    const engine = makeEngine({
      async onStop() {
        throw new HttpError(502, "El motor ha fallado al parar.");
      },
    });
    const sessions = createSessions({
      engine,
      clock,
      maxSessions: 2,
      maxViewers: 5,
      ttlMs: 60_000,
      viewerGraceMs: 45_000,
    });
    try {
      const first = await sessions.open(ace("a"));
      const kept = await sessions.open(ace("b"));
      await sessions.release(first.sessionId, first.playbackId);

      await assert.rejects(() => sessions.open(ace("c")), isCapacityError);
      assert.equal(engine.opens.includes(ace("c")), false);
      assert.equal(engine.stops.filter((id) => id === ace("a")).length, 1);
      assert.equal(sessions.stats().activeSessions, 2);
      assert.equal(sessions.stats().activeSessions <= 2, true);
      assert.equal(sessions.get(kept.sessionId)?.viewers.size, 1);

      await assert.rejects(() => sessions.open(ace("d")), isCapacityError);
      assert.equal(engine.opens.includes(ace("d")), false);
      assert.equal(sessions.stats().activeSessions, 2);
    } finally {
      await sessions.dispose();
    }
  });

  it("si la reconciliación para la sesión, la plaza se libera y el siguiente open() entra", async () => {
    const clock = manualClock(1_000_000);
    let stopShouldFail = true;
    const engine = makeEngine({
      async onStop(handle) {
        if (handle.aceId === ace("a") && stopShouldFail) {
          throw new HttpError(502, "El motor ha fallado al parar.");
        }
      },
    });
    const sessions = createSessions({
      engine,
      clock,
      maxSessions: 1,
      maxViewers: 5,
      ttlMs: 60_000,
      viewerGraceMs: 45_000,
    });
    try {
      const first = await sessions.open(ace("a"));
      await sessions.release(first.sessionId, first.playbackId);

      await assert.rejects(() => sessions.open(ace("b")), isCapacityError);
      assert.equal(engine.opens.includes(ace("b")), false);
      assert.equal(sessions.stats().activeSessions, 1);

      stopShouldFail = false;
      await clock.advance(STOP_RETRY_DELAYS_MS[0]);
      assert.equal(engine.stops.filter((id) => id === ace("a")).length, 2);
      assert.equal(sessions.stats().activeSessions, 0);

      const opened = await sessions.open(ace("b"));
      assert.ok(opened.sessionId);
      assert.equal(engine.opens.includes(ace("b")), true);
      assert.equal(sessions.stats().activeSessions, 1);
    } finally {
      await sessions.dispose();
    }
  });

  it("dispose() durante una parada no confirmada cancela reintentos y no cuelga", async () => {
    const clock = manualClock(1_000_000);
    const engine = makeEngine({
      async onStop() {
        throw new HttpError(502, "El motor ha fallado al parar.");
      },
    });
    const sessions = createSessions({
      engine,
      clock,
      maxSessions: 1,
      maxViewers: 5,
      ttlMs: 60_000,
      viewerGraceMs: 45_000,
    });
    const first = await sessions.open(ace("a"));
    await sessions.release(first.sessionId, first.playbackId);
    await assert.rejects(() => sessions.open(ace("b")), isCapacityError);
    const stopsBeforeDispose = engine.stops.length;

    await sessions.dispose();
    assert.equal(sessions.stats().activeSessions, 0);

    await clock.advance(STOP_RETRY_DELAYS_MS[0] + STOP_RETRY_DELAYS_MS[1] + 1_000);
    assert.equal(engine.stops.length, stopsBeforeDispose + 1);
    assert.equal(sessions.stats().activeSessions, 0);
  });

  it("si el espectador vuelve y se va, no hay 503 espurio cuando la víctima recupera la gracia", async () => {
    const clock = manualClock(1_000_000);
    const engine = makeEngine();
    const sessions = createSessions({
      engine,
      clock,
      maxSessions: 1,
      maxViewers: 5,
      ttlMs: 60_000,
      viewerGraceMs: 45_000,
    });
    try {
      const first = await sessions.open(ace("a"));
      await sessions.release(first.sessionId, first.playbackId);

      const openingB = sessions.open(ace("b"));
      for (let i = 0; i < 4; i += 1) await Promise.resolve();
      assert.equal(sessions.get(first.sessionId)?.viewers.size, 0);
      assert.equal(engine.stops.length, 0);
      const reused = await sessions.open(ace("a"));
      assert.equal(reused.sessionId, first.sessionId);
      assert.equal(engine.stops.length, 0);
      await sessions.release(reused.sessionId, reused.playbackId);

      const opened = await openingB;
      assert.ok(opened.sessionId);
      assert.equal(engine.opens.includes(ace("b")), true);
      assert.equal(sessions.stats().activeSessions, 1);
      assert.equal(sessions.get(opened.sessionId)?.aceId, ace("b"));
    } finally {
      await sessions.dispose();
    }
  });

  it("dos open() concurrentes: quien desaloja con stop lento se queda la plaza al confirmar", async () => {
    const clock = manualClock(1_000_000);
    const stopGate = deferred<void>();
    const engine = makeEngine({
      async onStop(handle) {
        if (handle.aceId === ace("a")) return stopGate.promise;
      },
    });
    const sessions = createSessions({
      engine,
      clock,
      maxSessions: 2,
      maxViewers: 5,
      ttlMs: 60_000,
      viewerGraceMs: 45_000,
    });
    try {
      const first = await sessions.open(ace("a"));
      const kept = await sessions.open(ace("b"));
      await sessions.release(first.sessionId, first.playbackId);

      const openC = sessions.open(ace("c"));
      await flushUntil(() => engine.stops.includes(ace("a")));
      const openD = sessions.open(ace("d"));
      await flush();
      assert.equal(engine.stops.filter((id) => id === ace("a")).length, 1);
      assert.equal(engine.opens.includes(ace("c")), false);
      assert.equal(engine.opens.includes(ace("d")), false);

      stopGate.resolve();
      const openedC = await openC;
      await assert.rejects(() => openD, isCapacityError);
      assert.equal(openedC.sessionId.length > 0, true);
      assert.equal(sessions.get(openedC.sessionId)?.aceId, ace("c"));
      assert.equal(engine.opens.includes(ace("c")), true);
      assert.equal(engine.opens.includes(ace("d")), false);
      assert.equal(sessions.get(kept.sessionId)?.viewers.size, 1);
      assert.equal(sessions.stats().activeSessions, 2);
    } finally {
      stopGate.resolve();
      await sessions.dispose();
    }
  });

  it("un stop lento que falla y más de cuatro reintentos no liberan la plaza", async () => {
    const clock = manualClock(1_000_000);
    const firstStop = deferred<void>();
    let stopShouldFail = true;
    let stopCallsA = 0;
    const engine = makeEngine({
      async onStop(handle) {
        if (handle.aceId !== ace("a")) return;
        stopCallsA += 1;
        if (stopCallsA === 1) await firstStop.promise;
        if (stopShouldFail) throw new HttpError(502, "El motor ha fallado al parar.");
      },
    });
    const sessions = createSessions({
      engine,
      clock,
      maxSessions: 1,
      maxViewers: 5,
      ttlMs: 60_000,
      viewerGraceMs: 45_000,
    });
    try {
      const first = await sessions.open(ace("a"));
      await sessions.release(first.sessionId, first.playbackId);

      const openingB = sessions.open(ace("b"));
      await flushUntil(() => engine.stops.includes(ace("a")));
      await clock.advance(5_000);
      assert.equal(sessions.stats().activeSessions, 1);
      firstStop.reject(new HttpError(502, "El motor ha tardado demasiado en parar."));
      await assert.rejects(() => openingB, isCapacityError);
      assert.equal(sessions.stats().activeSessions, 1);
      assert.equal(engine.opens.includes(ace("b")), false);

      for (let attempt = 1; attempt <= 6; attempt += 1) {
        await assert.rejects(() => sessions.open(ace("b")), isCapacityError);
        assert.equal(sessions.stats().activeSessions, 1);
        await clock.advance(stopRetryDelayMs(attempt));
        assert.equal(sessions.stats().activeSessions, 1);
        assert.equal(engine.opens.includes(ace("b")), false);
      }
      assert.equal(engine.stops.filter((id) => id === ace("a")).length >= 6, true);

      stopShouldFail = false;
      await clock.advance(stopRetryDelayMs(engine.stops.filter((id) => id === ace("a")).length));
      assert.equal(sessions.stats().activeSessions, 0);

      const opened = await sessions.open(ace("b"));
      assert.ok(opened.sessionId);
      assert.equal(sessions.stats().activeSessions, 1);
    } finally {
      firstStop.resolve();
      await sessions.dispose();
    }
  });

  it("dispose() tras timeout y reintentos pendientes no deja timers ni cuelga", async () => {
    const clock = manualClock(1_000_000);
    const firstStop = deferred<void>();
    let stopCallsA = 0;
    const engine = makeEngine({
      async onStop(handle) {
        if (handle.aceId === ace("a")) {
          stopCallsA += 1;
          if (stopCallsA === 1) await firstStop.promise;
        }
        throw new HttpError(502, "El motor ha fallado al parar.");
      },
    });
    const sessions = createSessions({
      engine,
      clock,
      maxSessions: 1,
      maxViewers: 5,
      ttlMs: 60_000,
      viewerGraceMs: 45_000,
    });
    const first = await sessions.open(ace("a"));
    await sessions.release(first.sessionId, first.playbackId);
    const openingB = sessions.open(ace("b"));
    await flushUntil(() => engine.stops.includes(ace("a")));
    await clock.advance(5_000);
    firstStop.reject(new HttpError(502, "El motor ha tardado demasiado en parar."));
    await assert.rejects(() => openingB, isCapacityError);
    assert.equal(sessions.stats().activeSessions, 1);

    const stopsBeforeDispose = engine.stops.length;
    await sessions.dispose();
    assert.equal(sessions.stats().activeSessions, 0);
    await clock.advance(30_000);
    assert.equal(engine.stops.length, stopsBeforeDispose + 1);
    assert.equal(sessions.stats().activeSessions, 0);
  });

  it("si D llega en la misma microtarea en que termina el stop, C se queda el hueco", async () => {
    const clock = manualClock(1_000_000);
    const stopGate = deferred<void>();
    const engine = makeEngine({
      async onStop(handle) {
        if (handle.aceId === ace("a")) return stopGate.promise;
      },
    });
    const sessions = createSessions({
      engine,
      clock,
      maxSessions: 2,
      maxViewers: 5,
      ttlMs: 60_000,
      viewerGraceMs: 45_000,
    });
    try {
      const first = await sessions.open(ace("a"));
      const kept = await sessions.open(ace("b"));
      await sessions.release(first.sessionId, first.playbackId);

      const openC = sessions.open(ace("c"));
      await flushUntil(() => engine.stops.includes(ace("a")));

      let openD: Promise<{ sessionId: string; playbackId: string; manifestUrl: string }> | undefined;
      void stopGate.promise.then(() => {
        openD = sessions.open(ace("d"));
      });
      stopGate.resolve();
      await Promise.resolve();
      await Promise.resolve();
      assert.ok(openD);

      const openedC = await openC;
      await assert.rejects(() => openD!, isCapacityError);
      assert.equal(sessions.get(openedC.sessionId)?.aceId, ace("c"));
      assert.equal(engine.opens.includes(ace("c")), true);
      assert.equal(engine.opens.includes(ace("d")), false);
      assert.equal(sessions.get(kept.sessionId)?.viewers.size, 1);
      assert.equal(sessions.stats().activeSessions, 2);
      assert.equal(sessions.stats().activeSessions <= 2, true);
    } finally {
      stopGate.resolve();
      await sessions.dispose();
    }
  });
});
