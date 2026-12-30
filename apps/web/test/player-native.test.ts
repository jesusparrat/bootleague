import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Api } from "../src/api.ts";
import { createFullscreenAdapter, type FullscreenVideoLike } from "../src/fullscreen.ts";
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

function installNativeEnv() {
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

  return () => {
    Object.defineProperty(globalThis, "window", { value: prevWindow, configurable: true, writable: true });
    Object.defineProperty(globalThis, "document", { value: prevDocument, configurable: true, writable: true });
    Object.defineProperty(globalThis, "fetch", { value: prevFetch, configurable: true, writable: true });
  };
}

describe("player HLS nativo (watchdog y error antes de playing)", () => {
  it("si video emite error antes de onPlaying, recarga una vez y no pisa reloadUsed al entrar en playing", async () => {
    const restore = installNativeEnv();
    const video = new FakeVideo();
    let fatalCalls = 0;
    const api = {
      open: async () => ({
        sessionId: "11111111-1111-4111-8111-111111111111",
        playbackId: "22222222-2222-4222-8222-222222222222",
        manifestUrl: "/v1/hls/11111111-1111-4111-8111-111111111111/index.m3u8",
      }),
      release: async () => ({ ok: true }),
      sessionStat: async () => ({ available: false, stat: null }),
    } as unknown as Api;

    const player = createPlayer(video as unknown as HTMLVideoElement, api, "tok", () => undefined, {
      onFatal: () => {
        fatalCalls += 1;
      },
    });

    try {
      // Simula que el primer play() falla (p. ej. autoplay o carga inicial) sin haber disparado playing aún.
      let firstPlay = true;
      const origPlay = video.play.bind(video);
      video.play = async () => {
        if (firstPlay) {
          firstPlay = false;
          throw new Error("autoplay");
        }
        return origPlay();
      };

      await player.play("a".repeat(40), "Canal iOS");

      // Error ANTES de onPlaying: debe hacer la recarga única sin llamar aún a onFatal.
      const loadsBefore = video.loadCalls;
      video.emit("error");
      await new Promise((resolve) => setTimeout(resolve, 10));
      assert.equal(fatalCalls, 0);
      assert.equal(video.loadCalls, loadsBefore + 1);
      assert.equal(video.src, "/v1/hls/11111111-1111-4111-8111-111111111111/index.m3u8");

      // Ahora dispara playing tras la recarga: NO debe resetear reloadUsed a false.
      video.emit("playing");

      // Segundo error tras haber consumido la recarga única: debe escalar a onFatal, no entrar en bucle.
      video.emit("error");
      await new Promise((resolve) => setTimeout(resolve, 10));
      assert.equal(fatalCalls, 1);
    } finally {
      await player.destroy();
      restore();
    }
  });

  it("syncFromVideo() sincroniza snapshots reales tras webkitendfullscreen y mantiene playsinline", async () => {
    const restore = installNativeEnv();
    const attrs = new Map<string, string>();
    const video = new FakeVideo() as FakeVideo & {
      playsInline?: boolean;
      setAttribute?: (name: string, value: string) => void;
    };
    video.setAttribute = (name: string, value: string) => {
      attrs.set(name, value);
    };
    const phases: string[] = [];
    const messages: string[] = [];

    const api = {
      open: async () => ({
        sessionId: "33333333-3333-4333-8333-333333333333",
        playbackId: "44444444-4444-4444-8444-444444444444",
        manifestUrl: "/v1/hls/33333333-3333-4333-8333-333333333333/index.m3u8",
      }),
      release: async () => ({ ok: true }),
      sessionStat: async () => ({ available: false, stat: null }),
    } as unknown as Api;

    const player = createPlayer(video as unknown as HTMLVideoElement, api, "tok", () => undefined);
    const unsubscribe = player.subscribe((snap) => {
      phases.push(snap.phase);
      messages.push(snap.message);
    });

    try {
      assert.equal(video.playsInline, true);
      assert.equal(attrs.get("playsinline"), "");
      assert.equal(attrs.get("webkit-playsinline"), "");

      await player.play("b".repeat(40), "Canal iPhone");
      video.emit("playing");
      assert.equal(player.getSnapshot().phase, "playing");

      // Al salir de fullscreen en iOS el vídeo queda pausado: syncFromVideo actualiza snapshot y mensaje.
      video.playsInline = false;
      video.paused = true;
      video.emit("webkitendfullscreen");
      assert.equal(video.playsInline, true);

      player.syncFromVideo("La reproducción se ha pausado al salir de pantalla completa. Pulsa para reanudar.");
      assert.equal(player.getSnapshot().phase, "paused");
      assert.match(messages.at(-1) ?? "", /pausado al salir/i);

      // Si luego se reanuda el vídeo, syncFromVideo refleja playing sin quedarse colgado.
      video.paused = false;
      player.syncFromVideo();
      assert.equal(player.getSnapshot().phase, "playing");
      assert.equal(phases.at(-1), "playing");
    } finally {
      unsubscribe();
      await player.destroy();
      restore();
    }
  });

  it("Player.play() al cambiar de fuente cancela el postExitTimer pendiente del adaptador fullscreen", async () => {
    const restore = installNativeEnv();
    const video = new FakeVideo() as FakeVideo & {
      webkitDisplayingFullscreen?: boolean;
      webkitEnterFullscreen?: () => void;
      webkitExitFullscreen?: () => void;
    };
    video.webkitDisplayingFullscreen = false;
    video.webkitEnterFullscreen = () => {
      video.webkitDisplayingFullscreen = true;
    };
    video.webkitExitFullscreen = () => {
      video.webkitDisplayingFullscreen = false;
    };

    const doc = {
      fullscreenElement: null,
      webkitFullscreenElement: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    };

    const fullscreen = createFullscreenAdapter({
      container: {},
      video: video as unknown as FullscreenVideoLike,
      doc,
      postExitResumeDelayMs: 30,
    });

    let openCount = 0;
    const api = {
      open: async () => {
        openCount += 1;
        return {
          sessionId: `55555555-5555-4555-8555-55555555555${openCount}`,
          playbackId: `66666666-6666-4666-8666-66666666666${openCount}`,
          manifestUrl: `/v1/hls/session-${openCount}/index.m3u8`,
        };
      },
      release: async () => ({ ok: true }),
      sessionStat: async () => ({ available: false, stat: null }),
    } as unknown as Api;

    const player = createPlayer(video as unknown as HTMLVideoElement, api, "tok", () => undefined, {
      onManualPause: () => fullscreen.markManualPause(),
      onSourceSwitch: () => fullscreen.cancelPendingResume(),
    });

    try {
      await player.play("c".repeat(40), "Canal 1");
      video.emit("playing");

      // Entra y sale de fullscreen mientras sigue reproduciendo -> arma postExitTimer (30 ms).
      await fullscreen.enter();
      video.webkitDisplayingFullscreen = false;
      video.paused = false;
      video.emit("webkitendfullscreen");

      // Cambia de fuente antes de que venza el timer: Player.play() dispara onSourceSwitch -> cancelPendingResume().
      await player.play("d".repeat(40), "Canal 2");
      const playsAfterSwitch = video.playCalls;
      // Si el vídeo se pausa tras el cambio de fuente, el timer antiguo NO debe disparar un play() fantasma.
      video.paused = true;
      await new Promise((resolve) => setTimeout(resolve, 55));

      assert.equal(video.playCalls, playsAfterSwitch);
    } finally {
      fullscreen.destroy();
      await player.destroy();
      restore();
    }
  });

  it("fullscreen iOS: pausa transitoria de Safari al pulsar X reanuda; pausa deliberada (>= 1 s) sincroniza Player.syncFromVideo() sin forzar play()", async () => {
    const restore = installNativeEnv();
    const video = new FakeVideo() as FakeVideo & {
      webkitDisplayingFullscreen?: boolean;
      webkitPresentationMode?: string;
      webkitEnterFullscreen?: () => void;
    };
    video.webkitDisplayingFullscreen = false;
    video.webkitPresentationMode = "inline";
    video.webkitEnterFullscreen = () => {
      video.webkitDisplayingFullscreen = true;
      video.webkitPresentationMode = "fullscreen";
    };

    const doc = {
      fullscreenElement: null,
      webkitFullscreenElement: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    };

    let clockMs = 10_000;
    let playerRef: ReturnType<typeof createPlayer> | null = null;
    const fullscreen = createFullscreenAdapter({
      container: {},
      video: video as unknown as FullscreenVideoLike,
      doc,
      now: () => clockMs,
      postExitResumeDelayMs: 0,
      onPlaybackSync: () => playerRef?.syncFromVideo(),
      onExit: () => playerRef?.syncFromVideo(),
      onResumeBlocked: (message) => playerRef?.syncFromVideo(message),
    });

    const api = {
      open: async () => ({
        sessionId: "77777777-7777-4777-8777-777777777777",
        playbackId: "88888888-8888-4888-8888-888888888888",
        manifestUrl: "/v1/hls/77777777-7777-4777-8777-777777777777/index.m3u8",
      }),
      release: async () => ({ ok: true }),
      sessionStat: async () => ({ available: false, stat: null }),
    } as unknown as Api;

    const player = createPlayer(video as unknown as HTMLVideoElement, api, "tok", () => undefined, {
      onManualPause: () => fullscreen.markManualPause(),
      onSourceSwitch: () => fullscreen.cancelPendingResume(),
    });
    playerRef = player;

    try {
      await player.play("e".repeat(40), "Canal iPhone");
      video.emit("playing");
      assert.equal(player.getSnapshot().phase, "playing");

      // Caso 1: Safari emite pause justo al pulsar la X (< 1 s antes de webkitendfullscreen) -> reanuda.
      await fullscreen.enter();
      const playsBeforeQuickExit = video.playCalls;
      video.paused = true;
      video.emit("pause");
      clockMs += 100;
      video.webkitDisplayingFullscreen = false;
      video.webkitPresentationMode = "inline";
      video.emit("webkitendfullscreen");
      await new Promise((resolve) => setTimeout(resolve, 0));

      assert.equal(video.playCalls, playsBeforeQuickExit + 1);
      assert.equal(player.getSnapshot().phase, "playing");

      // Caso 2: Pausa deliberada dentro de fullscreen (>= 1 s) -> NO fuerza play() y queda pausado.
      await fullscreen.enter();
      const playsBeforePause = video.playCalls;
      video.paused = true;
      video.emit("pause");
      clockMs += 1_500;
      video.webkitDisplayingFullscreen = false;
      video.webkitPresentationMode = "inline";
      video.emit("webkitendfullscreen");

      assert.equal(video.playCalls, playsBeforePause);
      assert.equal(player.getSnapshot().phase, "paused");
      assert.match(player.getSnapshot().message, /pausado/i);
    } finally {
      fullscreen.destroy();
      await player.destroy();
      restore();
    }
  });
});
