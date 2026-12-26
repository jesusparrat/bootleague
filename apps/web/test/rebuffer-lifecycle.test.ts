import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { emptyCatalog } from "@bootleague/domain";
import type { Api, SessionTelemetry } from "../src/api.ts";
import {
  createPlayer,
  REBUFFER_ANNOUNCE_MS,
  REBUFFER_STALL_MS,
  type PlayerState,
} from "../src/player.ts";

class FakeEventTarget {
  private listeners = new Map<string, Set<(...args: unknown[]) => void>>();

  addEventListener(type: string, listener: (...args: unknown[]) => void) {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: (...args: unknown[]) => void) {
    this.listeners.get(type)?.delete(listener);
  }

  dispatch(type: string, event: Record<string, unknown> = {}) {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event);
    }
  }
}

class FakeVideo extends FakeEventTarget {
  paused = true;
  ended = false;
  currentTime = 0;
  src = "";
  buffered = { length: 0, start: () => 0, end: () => 0 };
  pause() {
    this.paused = true;
  }
  play() {
    this.paused = false;
    return Promise.resolve();
  }
  removeAttribute(name: string) {
    if (name === "src") this.src = "";
  }
  load() {
    /* noop */
  }
  canPlayType(mime: string) {
    return mime === "application/vnd.apple.mpegurl" ? "probably" : "";
  }
}

type FakeTimer = {
  id: number;
  at: number;
  fn: () => void;
  cleared: boolean;
};

class FakeClock {
  now = 0;
  private nextId = 1;
  private timers = new Map<number, FakeTimer>();

  setTimeout = (fn: () => void, ms = 0): number => {
    const id = this.nextId++;
    this.timers.set(id, { id, at: this.now + Math.max(0, ms), fn, cleared: false });
    return id;
  };

  clearTimeout = (id: number): void => {
    const timer = this.timers.get(id);
    if (timer) timer.cleared = true;
    this.timers.delete(id);
  };

  setInterval = (_fn: () => void, _ms = 0): number => {
    return this.nextId++;
  };

  clearInterval = (_id: number): void => {
    /* noop */
  };

  advance(ms: number): void {
    const target = this.now + ms;
    while (true) {
      let earliest: FakeTimer | null = null;
      for (const timer of this.timers.values()) {
        if (timer.cleared || timer.at > target) continue;
        if (!earliest || timer.at < earliest.at || (timer.at === earliest.at && timer.id < earliest.id)) {
          earliest = timer;
        }
      }
      if (!earliest) break;
      this.now = earliest.at;
      this.timers.delete(earliest.id);
      earliest.fn();
    }
    this.now = target;
  }

  pendingCount(): number {
    return this.timers.size;
  }
}

const origWindow = globalThis.window;
const origDocument = globalThis.document;
const origFetch = globalThis.fetch;

let fakeDoc: FakeEventTarget & { hidden: boolean };
let fakeClock: FakeClock;

beforeEach(() => {
  fakeClock = new FakeClock();
  fakeDoc = Object.assign(new FakeEventTarget(), { hidden: false });
  const fakeWin = Object.assign(new FakeEventTarget(), {
    setTimeout: fakeClock.setTimeout,
    clearTimeout: fakeClock.clearTimeout,
    setInterval: fakeClock.setInterval,
    clearInterval: fakeClock.clearInterval,
  });
  (globalThis as unknown as { document: unknown }).document = fakeDoc;
  (globalThis as unknown as { window: unknown }).window = fakeWin;
  globalThis.fetch = async () =>
    new Response("#EXTM3U\n#EXTINF:2,\nseg.ts\n", { status: 200 });
});

afterEach(() => {
  (globalThis as unknown as { window: unknown }).window = origWindow;
  (globalThis as unknown as { document: unknown }).document = origDocument;
  globalThis.fetch = origFetch;
});

function makeApi(statFn: () => Promise<{ available: boolean; stat: SessionTelemetry | null; statError: string | null }>): Api {
  let sessionSeq = 1;
  return {
    catalog: async () => emptyCatalog(),
    me: async () => ({ role: "admin", deviceId: "d1" }),
    open: async () => {
      const id = `sess-${sessionSeq++}`;
      return { sessionId: id, playbackId: `pb-${id}`, manifestUrl: `/v1/hls/${id}/index.m3u8` };
    },
    release: async () => undefined,
    sessionStat: statFn,
    reportSourceHealth: async () => ({ source: null as never }),
    addChannel: async () => { throw new Error("unused"); },
    removeChannel: async () => emptyCatalog(),
    importM3u: async () => { throw new Error("unused"); },
    updateChannel: async () => { throw new Error("unused"); },
    addSource: async () => { throw new Error("unused"); },
    updateSource: async () => { throw new Error("unused"); },
    removeSource: async () => ({ catalog: emptyCatalog() }),
    reorderSources: async () => ({ catalog: emptyCatalog() }),
    events: async () => [],
    addEvent: async () => { throw new Error("unused"); },
    removeEvent: async () => ({ catalog: emptyCatalog() }),
    importEvents: async () => { throw new Error("unused"); },
    createPairingCode: async () => ({ code: "123456", expiresAt: new Date().toISOString() }),
    clearHlsAuth: async () => undefined,
  };
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve();
  }
}

describe("rebuffering lifecycle and stall timer", () => {
  it("arranque inicial mantiene hasPlayedCurrentGeneration=false y no activa stall de rebuffering", async () => {
    const video = new FakeVideo();
    const states: PlayerState[] = [];
    const api = makeApi(async () => ({ available: false, stat: null, statError: null }));
    const player = createPlayer(video as unknown as HTMLVideoElement, api, "tok", (s) => states.push(s));

    await player.play("a".repeat(40), "Canal prueba");
    assert.equal(states.at(-1)?.hasPlayedCurrentGeneration, false);
    assert.equal(states.at(-1)?.rebufferStalled, false);

    video.paused = false;
    video.dispatch("waiting");
    assert.equal(states.at(-1)?.phase, "buffering");
    assert.equal(states.at(-1)?.hasPlayedCurrentGeneration, false);

    fakeClock.advance(REBUFFER_STALL_MS + 1000);
    await flushMicrotasks();
    assert.equal(states.at(-1)?.rebufferStalled, false);
    assert.equal(states.at(-1)?.rebufferAnnounced, false);

    await player.destroy();
  });

  it("rebuffering tras playing: microcorte 1 s, anuncio 1500 ms, 4499 ms sin stall, 4500 ms con stall", async () => {
    const video = new FakeVideo();
    const states: PlayerState[] = [];
    const api = makeApi(async () => ({ available: false, stat: null, statError: null }));
    const player = createPlayer(video as unknown as HTMLVideoElement, api, "tok", (s) => states.push(s));

    await player.play("a".repeat(40), "Canal prueba");
    video.paused = false;
    video.dispatch("playing");
    assert.equal(states.at(-1)?.hasPlayedCurrentGeneration, true);
    assert.equal(states.at(-1)?.phase, "playing");

    video.dispatch("waiting");
    assert.equal(states.at(-1)?.phase, "buffering");
    assert.equal(states.at(-1)?.hasPlayedCurrentGeneration, true);
    assert.equal(states.at(-1)?.rebufferStalled, false);
    assert.equal(states.at(-1)?.rebufferAnnounced, false);

    // Microcorte de 1 s: sin botón ni anuncio
    fakeClock.advance(1000);
    assert.equal(states.at(-1)?.rebufferStalled, false);
    assert.equal(states.at(-1)?.rebufferAnnounced, false);

    // Al llegar a 1500 ms: se anuncia una vez
    fakeClock.advance(REBUFFER_ANNOUNCE_MS - 1000);
    assert.equal(states.at(-1)?.rebufferAnnounced, true);
    assert.equal(states.at(-1)?.rebufferStalled, false);

    // A los 4499 ms: sigue sin stall
    fakeClock.advance(REBUFFER_STALL_MS - REBUFFER_ANNOUNCE_MS - 1);
    assert.equal(states.at(-1)?.rebufferStalled, false);

    // A los 4500 ms exactos: activa rebufferStalled
    fakeClock.advance(1);
    assert.equal(states.at(-1)?.rebufferStalled, true);
    assert.equal(states.at(-1)?.rebufferAnnounced, true);

    await player.destroy();
  });

  it("actualizaciones periódicas de telemetría no reinician el temporizador de 4500 ms", async () => {
    const video = new FakeVideo();
    const states: PlayerState[] = [];
    let pollCount = 0;
    const api = makeApi(async () => {
      pollCount += 1;
      return {
        available: true,
        stat: { status: "buf", peers: pollCount, progress: null, speedDown: 120 },
        statError: null,
      };
    });
    const player = createPlayer(video as unknown as HTMLVideoElement, api, "tok", (s) => states.push(s));

    await player.play("a".repeat(40), "Canal prueba");
    video.paused = false;
    video.dispatch("playing");

    video.dispatch("waiting");
    const initialPolls = pollCount;

    // Avanza en tramos para disparar varios polls de telemetría durante el buffering
    fakeClock.advance(2000);
    await flushMicrotasks();
    fakeClock.advance(2000);
    await flushMicrotasks();
    assert.ok(pollCount > initialPolls, "debe haber polls de telemetría durante el buffering");
    assert.equal(states.at(-1)?.rebufferStalled, false);

    // Completa los 4500 ms totales: debe saltar aunque hayan llegado polls intermedios
    fakeClock.advance(500);
    await flushMicrotasks();
    assert.equal(states.at(-1)?.rebufferStalled, true);

    await player.destroy();
  });

  it("cancela y reinicia el episodio al recuperar playing", async () => {
    const video = new FakeVideo();
    const states: PlayerState[] = [];
    const api = makeApi(async () => ({ available: false, stat: null, statError: null }));
    const player = createPlayer(video as unknown as HTMLVideoElement, api, "tok", (s) => states.push(s));

    await player.play("a".repeat(40), "Canal prueba");
    video.paused = false;
    video.dispatch("playing");

    video.dispatch("waiting");
    fakeClock.advance(3000);
    video.dispatch("playing");
    assert.equal(states.at(-1)?.phase, "playing");
    assert.equal(states.at(-1)?.rebufferStalled, false);
    assert.equal(states.at(-1)?.rebufferAnnounced, false);

    // El temporizador del primer episodio no debe disparar después de recuperar playing
    fakeClock.advance(5000);
    assert.equal(states.at(-1)?.rebufferStalled, false);

    // Un segundo episodio empieza desde cero
    video.dispatch("waiting");
    fakeClock.advance(4499);
    assert.equal(states.at(-1)?.rebufferStalled, false);
    fakeClock.advance(1);
    assert.equal(states.at(-1)?.rebufferStalled, true);

    await player.destroy();
  });

  it("cancela el temporizador al cambiar de fuente, parar o llamar a destroy", async () => {
    const video = new FakeVideo();
    const states: PlayerState[] = [];
    const api = makeApi(async () => ({ available: false, stat: null, statError: null }));
    const player = createPlayer(video as unknown as HTMLVideoElement, api, "tok", (s) => states.push(s));

    // Cambio de fuente
    await player.play("a".repeat(40), "Fuente 1");
    video.paused = false;
    video.dispatch("playing");
    video.dispatch("waiting");
    fakeClock.advance(3000);

    await player.play("b".repeat(40), "Fuente 2");
    assert.equal(states.at(-1)?.hasPlayedCurrentGeneration, false);
    assert.equal(states.at(-1)?.rebufferStalled, false);
    fakeClock.advance(5000);
    assert.equal(states.at(-1)?.rebufferStalled, false);

    // Stop
    video.paused = false;
    video.dispatch("playing");
    video.dispatch("waiting");
    fakeClock.advance(2000);
    await player.stop();
    assert.equal(states.at(-1)?.phase, "idle");
    assert.equal(states.at(-1)?.rebufferStalled, false);
    fakeClock.advance(5000);
    assert.equal(states.at(-1)?.rebufferStalled, false);

    // Destroy
    await player.play("c".repeat(40), "Fuente 3");
    video.paused = false;
    video.dispatch("playing");
    video.dispatch("waiting");
    fakeClock.advance(2000);
    await player.destroy();
    const afterDestroyCount = states.length;
    fakeClock.advance(6000);
    assert.equal(states.length, afterDestroyCount);
  });
});
