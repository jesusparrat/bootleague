import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { manualClock } from "../src/clock.ts";
import type { Engine, PlaybackHandle } from "../src/engine.ts";
import { HttpError } from "../src/errors.ts";
import { createSessions } from "../src/sessions.ts";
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

describe("desalojo de sesiones en gracia", () => {
  it("el zapping por encima del límite desaloja la gracia más antigua y abre el canal nuevo", async () => {
    const clock = manualClock(1_000_000);
    const engine = makeEngine();
    const sessions = createSessions({
      engine,
      clock,
      maxSessions: 5,
      maxViewers: 5,
      ttlMs: 60_000,
      viewerGraceMs: 45_000,
    });
    try {
      const ids = ["a", "b", "c", "d", "e", "f"].map(ace);
      let previous: { sessionId: string; playbackId: string } | undefined;
      for (const id of ids.slice(0, 5)) {
        if (previous) await sessions.release(previous.sessionId, previous.playbackId);
        previous = await sessions.open(id);
        await clock.advance(1);
      }
      assert.ok(previous);
      await sessions.release(previous.sessionId, previous.playbackId);
      assert.equal(sessions.stats().activeSessions, 5);
      assert.equal(engine.stops.length, 0);

      const opened = await sessions.open(ids[5]!);
      assert.ok(opened.sessionId);
      assert.equal(sessions.stats().activeSessions, 5);
      assert.deepEqual(engine.stops, [ids[0]]);
      assert.equal(engine.opens.includes(ids[5]!), true);
      const live = sessions.get(opened.sessionId);
      assert.ok(live);
      assert.equal(live.aceId, ids[5]);
      assert.equal(sessions.stats().sessions.some((item) => item.aceId === ids[0]!.slice(0, 6)), false);
    } finally {
      await sessions.dispose();
    }
  });

  it("en empate de expiresAt desaloja la sesión que se abrió antes", async () => {
    const clock = manualClock(1_000_000);
    const engine = makeEngine();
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
      const second = await sessions.open(ace("b"));
      await sessions.release(first.sessionId, first.playbackId);
      await sessions.release(second.sessionId, second.playbackId);
      const opened = await sessions.open(ace("c"));
      assert.ok(opened.sessionId);
      assert.deepEqual(engine.stops, [ace("a")]);
      assert.equal(sessions.get(second.sessionId)?.aceId, ace("b"));
    } finally {
      await sessions.dispose();
    }
  });

  it("con todas las sesiones ocupadas por espectadores sigue devolviendo p2p_capacity", async () => {
    const clock = manualClock(1_000_000);
    const engine = makeEngine();
    const sessions = createSessions({
      engine,
      clock,
      maxSessions: 3,
      maxViewers: 5,
      ttlMs: 60_000,
      viewerGraceMs: 45_000,
    });
    try {
      await sessions.open(ace("a"));
      await sessions.open(ace("b"));
      await sessions.open(ace("c"));
      await assert.rejects(
        () => sessions.open(ace("d")),
        (error: unknown) =>
          error instanceof HttpError && error.status === 503 && error.code === "p2p_capacity",
      );
      assert.equal(engine.stops.length, 0);
      assert.equal(engine.opens.length, 3);
      assert.equal(sessions.stats().activeSessions, 3);
      assert.equal(sessions.stats().sessions.every((item) => item.viewers > 0), true);
    } finally {
      await sessions.dispose();
    }
  });

  it("reutilizar un canal que sigue en gracia no desaloja a ningún otro", async () => {
    const clock = manualClock(1_000_000);
    const engine = makeEngine();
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
      const other = await sessions.open(ace("b"));
      await sessions.release(first.sessionId, first.playbackId);
      const reused = await sessions.open(ace("a"));
      assert.equal(reused.sessionId, first.sessionId);
      assert.equal(engine.stops.length, 0);
      assert.equal(engine.opens.length, 2);
      assert.equal(sessions.stats().activeSessions, 2);
      assert.equal(sessions.get(other.sessionId)?.viewers.size, 1);
      assert.equal(sessions.get(first.sessionId)?.viewers.size, 1);
    } finally {
      await sessions.dispose();
    }
  });

  it("si un espectador vuelve a la candidata no se desaloja ni se llama a engine.stop", async () => {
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
      const rejoined = sessions.open(ace("a"));
      const blocked = sessions.open(ace("b"));
      const reused = await rejoined;
      assert.equal(reused.sessionId, first.sessionId);
      await assert.rejects(
        () => blocked,
        (error: unknown) =>
          error instanceof HttpError && error.status === 503 && error.code === "p2p_capacity",
      );
      assert.equal(engine.stops.length, 0);
      assert.equal(sessions.get(first.sessionId)?.viewers.size, 1);
      assert.equal(sessions.stats().activeSessions, 1);
    } finally {
      await sessions.dispose();
    }
  });

  it("si el espectador entra mientras el desalojo espera el lock, no se para esa sesión", async () => {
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

      const newbie = sessions.open(ace("b"));
      const rejoined = sessions.open(ace("a"));
      const reused = await rejoined;
      assert.equal(reused.sessionId, first.sessionId);
      await assert.rejects(
        () => newbie,
        (error: unknown) =>
          error instanceof HttpError && error.status === 503 && error.code === "p2p_capacity",
      );
      assert.equal(engine.stops.length, 0);
      assert.equal(engine.opens.includes(ace("b")), false);
      assert.equal(sessions.get(first.sessionId)?.viewers.size, 1);
    } finally {
      await sessions.dispose();
    }
  });

  it("dos open() simultáneos al límite no superan maxSessions ni duplican engine.stop", async () => {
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
      const openD = sessions.open(ace("d"));
      await flush();
      assert.equal(engine.stops.filter((id) => id === ace("a")).length, 1);
      assert.equal(sessions.stats().activeSessions <= 2, true);

      stopGate.resolve();
      const results = await Promise.allSettled([openC, openD]);
      const fulfilled = results.filter((item) => item.status === "fulfilled");
      const rejected = results.filter((item) => item.status === "rejected");
      assert.equal(fulfilled.length, 1);
      assert.equal(rejected.length, 1);
      const denied = rejected[0];
      assert.equal(denied?.status, "rejected");
      if (denied?.status === "rejected") {
        assert.equal(denied.reason instanceof HttpError, true);
        assert.equal((denied.reason as HttpError).status, 503);
        assert.equal((denied.reason as HttpError).code, "p2p_capacity");
      }
      assert.equal(engine.stops.filter((id) => id === ace("a")).length, 1);
      assert.equal(engine.stops.includes(ace("b")), false);
      assert.equal(sessions.stats().activeSessions, 2);
      assert.equal(sessions.get(kept.sessionId)?.viewers.size, 1);
      assert.equal(sessions.stats().sessions.some((item) => item.viewers === 0), false);
    } finally {
      stopGate.resolve();
      await sessions.dispose();
    }
  });

  it("dos open() simultáneos con dos víctimas en gracia abren ambos canales", async () => {
    const clock = manualClock(1_000_000);
    const engine = makeEngine();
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
      const second = await sessions.open(ace("b"));
      await sessions.release(first.sessionId, first.playbackId);
      await clock.advance(1);
      await sessions.release(second.sessionId, second.playbackId);

      const [openedC, openedD] = await Promise.all([sessions.open(ace("c")), sessions.open(ace("d"))]);
      assert.ok(openedC.sessionId);
      assert.ok(openedD.sessionId);
      assert.equal(sessions.stats().activeSessions, 2);
      assert.equal(engine.stops.filter((id) => id === ace("a")).length, 1);
      assert.equal(engine.stops.filter((id) => id === ace("b")).length, 1);
    } finally {
      await sessions.dispose();
    }
  });
});
