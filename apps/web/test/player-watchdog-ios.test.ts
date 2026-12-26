import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Api } from "../src/api.ts";
import { createPlayer } from "../src/player.ts";

class FakeVideo {
  currentTime = 0;
  paused = false;
  ended = false;
  src = "";
  loadCalls = 0;
  playCalls = 0;
  srcHistory: string[] = [];
  private listeners = new Map<string, Set<() => void>>();

  canPlayType(type: string) {
    return type === "application/vnd.apple.mpegurl" ? "maybe" : "";
  }

  addEventListener(event: string, fn: () => void) {
    const set = this.listeners.get(event) ?? new Set();
    set.add(fn);
    this.listeners.set(event, set);
  }

  removeEventListener(event: string, fn: () => void) {
    this.listeners.get(event)?.delete(fn);
  }

  emit(event: string) {
    for (const fn of this.listeners.get(event) ?? []) fn();
  }

  pause() {
    this.paused = true;
  }

  removeAttribute(name: string) {
    if (name === "src") this.src = "";
  }

  load() {
    this.loadCalls += 1;
    this.currentTime = 0;
  }

  async play() {
    this.playCalls += 1;
    this.paused = false;
    this.srcHistory.push(this.src);
  }
}

export function installNativeEnv() {
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevFetch = globalThis.fetch;

  const docListeners = new Map<string, Set<() => void>>();
  const winListeners = new Map<string, Set<() => void>>();

  const fakeWindow = {
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    setInterval: globalThis.setInterval.bind(globalThis),
    clearInterval: globalThis.clearInterval.bind(globalThis),
    addEventListener(event: string, fn: () => void) {
      const set = winListeners.get(event) ?? new Set();
      set.add(fn);
      winListeners.set(event, set);
    },
    removeEventListener(event: string, fn: () => void) {
      winListeners.get(event)?.delete(fn);
    },
  };

  const fakeDocument = {
    hidden: false,
    addEventListener(event: string, fn: () => void) {
      const set = docListeners.get(event) ?? new Set();
      set.add(fn);
      docListeners.set(event, set);
    },
    removeEventListener(event: string, fn: () => void) {
      docListeners.get(event)?.delete(fn);
    },
  };

  Object.defineProperty(globalThis, "window", { value: fakeWindow, configurable: true, writable: true });
  Object.defineProperty(globalThis, "document", { value: fakeDocument, configurable: true, writable: true });
  Object.defineProperty(globalThis, "fetch", {
    value: async () => new Response("#EXTM3U\n#EXTINF:2,\n/v1/hls/s1/media?path=%2Face%2Fc%2Fa%2F0.ts\n", { status: 200 }),
    configurable: true,
    writable: true,
  });

  return Object.assign(() => {
    Object.defineProperty(globalThis, "window", { value: prevWindow, configurable: true, writable: true });
    Object.defineProperty(globalThis, "document", { value: prevDocument, configurable: true, writable: true });
    Object.defineProperty(globalThis, "fetch", { value: prevFetch, configurable: true, writable: true });
  }, {
    doc: fakeDocument,
    fireDoc(event: string) {
      for (const fn of docListeners.get(event) ?? []) fn();
    },
  });
}


const SESSION = {
  sessionId: "11111111-1111-4111-8111-111111111111",
  playbackId: "22222222-2222-4222-8222-222222222222",
  manifestUrl: "/v1/hls/11111111-1111-4111-8111-111111111111/index.m3u8",
};

async function setup(t: import("node:test").TestContext) {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout", "Date"] });
  const env = installNativeEnv();
  const video = new FakeVideo();
  let fatal = 0;
  const api = {
    open: async () => SESSION,
    release: async () => ({ ok: true }),
    sessionStat: async () => ({ available: false, stat: null }),
  } as unknown as Api;
  const player = createPlayer(video as unknown as HTMLVideoElement, api, "tok", () => undefined, {
    onFatal: () => {
      fatal += 1;
    },
  });
  await player.play("a".repeat(40), "Señal");
  return {
    env,
    video,
    player,
    fatalCount: () => fatal,
    async cleanup() {
      await player.destroy();
      env();
      t.mock.timers.reset();
    },
  };
}

describe("watchdog de iOS Safari en el reproductor", () => {
  it("no vigila la congelación antes de playing: manda la gracia de arranque de 40 s", async (t) => {
    const s = await setup(t);
    try {
      t.mock.timers.tick(30_000);
      assert.equal(s.fatalCount(), 0, "30 s sin imagen no es fallo (gracia P2P)");
      assert.equal(s.video.loadCalls, 1, "sin recarga por congelación antes de playing");
      t.mock.timers.tick(15_000);
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(s.fatalCount(), 1, "pasada la gracia de arranque, fatal");
    } finally {
      await s.cleanup();
    }
  });

  it("tras playing aplica la congelación en directo: recarga y luego fatal", async (t) => {
    const s = await setup(t);
    try {
      s.video.currentTime = 5;
      s.video.emit("playing");
      t.mock.timers.tick(18_000);
      assert.equal(s.video.loadCalls, 1);
      t.mock.timers.tick(9_000);
      assert.equal(s.video.loadCalls, 2, "una recarga a los ~22 s");
      t.mock.timers.tick(30_000);
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(s.fatalCount(), 1);
    } finally {
      await s.cleanup();
    }
  });

  it("con document.hidden pausa el watchdog y al volver reinicia los contadores", async (t) => {
    const s = await setup(t);
    try {
      s.video.currentTime = 5;
      s.video.emit("playing");
      s.env.doc.hidden = true;
      s.env.fireDoc("visibilitychange");
      t.mock.timers.tick(120_000);
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(s.fatalCount(), 0);
      assert.equal(s.video.loadCalls, 1, "oculta no recarga ni hace failover");

      s.env.doc.hidden = false;
      s.env.fireDoc("visibilitychange");
      t.mock.timers.tick(12_000);
      assert.equal(s.video.loadCalls, 1, "contadores a cero al volver visible");
      assert.equal(s.fatalCount(), 0);
    } finally {
      await s.cleanup();
    }
  });

  it("si video.play() rechaza tras la recarga del watchdog emite ready sin pasar por paused", async (t) => {
    t.mock.timers.enable({ apis: ["setInterval", "setTimeout", "Date"] });
    const env = installNativeEnv();
    const video = new FakeVideo();
    const phases: Array<{ phase: string; message: string }> = [];
    const api = {
      open: async () => SESSION,
      release: async () => ({ ok: true }),
      sessionStat: async () => ({ available: false, stat: null }),
    } as unknown as Api;
    const player = createPlayer(
      video as unknown as HTMLVideoElement,
      api,
      "tok",
      (st) => phases.push({ phase: st.phase, message: st.message }),
    );
    try {
      await player.play("a".repeat(40), "Señal");
      video.currentTime = 5;
      video.emit("playing");

      // Al recargar por congelación, pause() dispara el evento pause y play() rechaza (política Safari).
      video.pause = () => {
        video.paused = true;
        video.emit("pause");
      };
      video.play = async () => {
        throw new Error("NotAllowedError");
      };

      t.mock.timers.tick(25_000);
      await new Promise((resolve) => setImmediate(resolve));

      assert.equal(phases.some((p) => p.phase === "paused"), false, "nativeReloadPending debe absorber el pause de recarga");
      const last = phases.at(-1);
      assert.equal(last?.phase, "ready");
      assert.match(last?.message ?? "", /reanudar/i);
    } finally {
      await player.destroy();
      env();
      t.mock.timers.reset();
    }
  });
});
