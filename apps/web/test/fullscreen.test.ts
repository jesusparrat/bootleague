import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  createFullscreenAdapter,
  detectFullscreenSupport,
  type FullscreenDocumentLike,
  type FullscreenVideoLike,
} from "../src/fullscreen.ts";

function makeEmitter() {
  const listeners = new Map<string, Set<EventListenerOrEventListenerObject>>();
  return {
    addEventListener(type: string, listener: EventListenerOrEventListenerObject) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(listener);
    },
    removeEventListener(type: string, listener: EventListenerOrEventListenerObject) {
      listeners.get(type)?.delete(listener);
    },
    emit(type: string) {
      for (const listener of listeners.get(type) ?? []) {
        if (typeof listener === "function") listener(new Event(type));
        else listener.handleEvent(new Event(type));
      }
    },
  };
}

function makeFakeDoc(): FullscreenDocumentLike & { emit: (type: string) => void } {
  const emitter = makeEmitter();
  return {
    fullscreenElement: null,
    webkitFullscreenElement: null,
    ...emitter,
  };
}

function makeFakeVideo(overrides: Partial<FullscreenVideoLike> = {}): FullscreenVideoLike & {
  emit: (type: string) => void;
  enterCalls: number;
  exitCalls: number;
  playCalls: number;
} {
  const emitter = makeEmitter();
  const state = {
    paused: true,
    ended: false,
    readyState: 2,
    webkitDisplayingFullscreen: false,
    enterCalls: 0,
    exitCalls: 0,
    playCalls: 0,
    ...emitter,
    webkitEnterFullscreen() {
      state.enterCalls += 1;
      state.webkitDisplayingFullscreen = true;
    },
    webkitExitFullscreen() {
      state.exitCalls += 1;
      state.webkitDisplayingFullscreen = false;
    },
    async play() {
      state.playCalls += 1;
      state.paused = false;
    },
    ...overrides,
  };
  return state;
}

describe("adaptador de fullscreen PC + iOS", () => {
  it("si requestFullscreen() rechaza, hace fallback automático a video.webkitEnterFullscreen()", async () => {
    const doc = makeFakeDoc();
    const video = makeFakeVideo();
    let containerAttempts = 0;
    const changes: boolean[] = [];

    const adapter = createFullscreenAdapter({
      container: {
        requestFullscreen: async () => {
          containerAttempts += 1;
          throw new Error("Fullscreen rejected");
        },
      },
      video,
      doc,
      onChange: (active) => changes.push(active),
    });

    const result = await adapter.enter();
    assert.deepEqual(result, { ok: true, mode: "video" });
    assert.equal(containerAttempts, 1);
    assert.equal(video.enterCalls, 1);
    assert.equal(adapter.isActive(), true);
    assert.equal(changes.at(-1), true);

    const exitRes = await adapter.exit();
    assert.deepEqual(exitRes, { ok: true, mode: "none" });
    assert.equal(video.exitCalls, 1);
    assert.equal(adapter.isActive(), false);
    adapter.destroy();
  });

  it("informa al usuario si el vídeo aún no tiene metadatos y falla webkitEnterFullscreen()", async () => {
    const doc = makeFakeDoc();
    const video = makeFakeVideo({
      readyState: 0,
      webkitEnterFullscreen() {
        throw new Error("InvalidStateError");
      },
    });
    const adapter = createFullscreenAdapter({
      container: {},
      video,
      doc,
    });

    const result = await adapter.enter();
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.match(result.message, /no está listo/i);
    }
    adapter.destroy();
  });

  it("webkitendfullscreen reanuda solo si estaba reproduciendo antes y respeta pausa manual", async () => {
    const doc = makeFakeDoc();
    const video = makeFakeVideo({ paused: false });
    const adapter = createFullscreenAdapter({
      container: {},
      video,
      doc,
    });

    // Caso 1: estaba reproduciendo antes de entrar; Safari pausa en la transición -> reanuda.
    await adapter.enter();
    video.paused = true;
    video.emit("webkitendfullscreen");
    assert.equal(video.playCalls, 1);

    // Caso 2: usuario pausa manualmente -> NO reanuda al salir.
    video.paused = false;
    await adapter.enter();
    adapter.markManualPause();
    video.paused = true;
    video.emit("webkitendfullscreen");
    assert.equal(video.playCalls, 1);

    // Caso 3: estaba pausado antes de entrar -> NO reanuda al salir.
    video.paused = true;
    await adapter.enter();
    video.emit("webkitendfullscreen");
    assert.equal(video.playCalls, 1);

    adapter.destroy();
  });

  it("si Safari bloquea play() al salir de webkitendfullscreen, invoca onResumeBlocked", async () => {
    const doc = makeFakeDoc();
    const blocked: string[] = [];
    const video = makeFakeVideo({
      paused: false,
      play: () => Promise.reject(new Error("NotAllowedError")),
    });
    const adapter = createFullscreenAdapter({
      container: {},
      video,
      doc,
      onResumeBlocked: (msg) => blocked.push(msg),
    });

    await adapter.enter();
    video.paused = true;
    video.emit("webkitendfullscreen");
    await new Promise((resolve) => setTimeout(resolve, 0));

    assert.equal(blocked.length, 1);
    assert.match(blocked[0] ?? "", /reanudar/i);
    adapter.destroy();
  });

  it("P2.1: promesa obsoleta de requestFullscreen() no dispara fallback webkitEnterFullscreen() tras exit/destroy", async () => {
    const doc = makeFakeDoc();
    let rejectReq: ((err: Error) => void) | null = null;
    const video = makeFakeVideo();
    const adapter = createFullscreenAdapter({
      container: {
        requestFullscreen: () => new Promise<void>((_resolve, reject) => {
          rejectReq = reject;
        }),
      },
      video,
      doc,
    });

    const enterPromise = adapter.enter();
    await adapter.exit();
    rejectReq?.(new Error("late rejection"));
    await enterPromise;

    assert.equal(video.enterCalls, 0);
    assert.equal(adapter.isActive(), false);
    adapter.destroy();
  });

  it("P2.2: pausa dentro de fullscreen nativo (webkitDisplayingFullscreen) no fuerza play() al salir", async () => {
    const doc = makeFakeDoc();
    const notices: string[] = [];
    const video = makeFakeVideo({ paused: false });
    const adapter = createFullscreenAdapter({
      container: {},
      video,
      doc,
      onResumeBlocked: (msg) => notices.push(msg),
    });

    await adapter.enter();
    video.webkitDisplayingFullscreen = true;
    video.paused = true;
    video.emit("pause");
    video.webkitDisplayingFullscreen = false;
    video.emit("webkitendfullscreen");

    assert.equal(video.playCalls, 0);
    assert.equal(notices.length, 1);
    assert.match(notices[0] ?? "", /pausado/i);
    adapter.destroy();
  });

  it("destroy() mientras requestFullscreen() sigue pendiente no ejecuta fallback ni muta estado", async () => {
    const doc = makeFakeDoc();
    let rejectReq: ((err: Error) => void) | null = null;
    const changes: boolean[] = [];
    const video = makeFakeVideo();
    const adapter = createFullscreenAdapter({
      container: {
        requestFullscreen: () => new Promise<void>((_resolve, reject) => {
          rejectReq = reject;
        }),
      },
      video,
      doc,
      onChange: (active) => changes.push(active),
    });

    const enterPromise = adapter.enter();
    adapter.destroy();
    rejectReq?.(new Error("aborted after destroy"));
    await enterPromise;

    assert.equal(video.enterCalls, 0);
    assert.equal(changes.length, 0);
    assert.equal(adapter.isActive(), false);
  });

  it("detecta soporte real de fullscreen: con soporte, sin soporte y fallback iOS", () => {
    // Desktop con soporte estándar
    assert.equal(detectFullscreenSupport({
      doc: { fullscreenEnabled: true },
      container: { requestFullscreen: async () => undefined },
      video: {},
    }), true);

    // Desktop con soporte prefijado webkit
    assert.equal(detectFullscreenSupport({
      doc: { webkitFullscreenEnabled: true },
      container: { webkitRequestFullscreen: async () => undefined },
      video: {},
    }), true);

    // Navegador sin soporte o bloqueado por política (aun si existe requestFullscreen)
    assert.equal(detectFullscreenSupport({
      doc: { fullscreenEnabled: false, webkitFullscreenEnabled: false },
      container: { requestFullscreen: async () => undefined },
      video: {},
    }), false);

    // Sin APIs en documento, contenedor ni vídeo
    assert.equal(detectFullscreenSupport({
      doc: { fullscreenEnabled: false },
      container: {},
      video: {},
    }), false);

    // Fallback Safari iOS con webkitEnterFullscreen y webkitSupportsFullscreen=true
    assert.equal(detectFullscreenSupport({
      doc: { fullscreenEnabled: false },
      container: {},
      video: { webkitEnterFullscreen: () => undefined, webkitSupportsFullscreen: true },
    }), true);

    // Safari iOS con webkitSupportsFullscreen=false explícito
    assert.equal(detectFullscreenSupport({
      doc: { fullscreenEnabled: false },
      container: {},
      video: { webkitEnterFullscreen: () => undefined, webkitSupportsFullscreen: false },
    }), false);

    // Adaptador expone isSupported() consistente
    const unsupportedAdapter = createFullscreenAdapter({
      container: {},
      video: makeFakeVideo({ webkitEnterFullscreen: undefined, webkitSupportsFullscreen: false }),
      doc: { ...makeFakeDoc(), fullscreenEnabled: false, webkitFullscreenEnabled: false },
    });
    assert.equal(unsupportedAdapter.isSupported(), false);
    unsupportedAdapter.destroy();
  });

  it("en iOS llama directamente a webkitEnterFullscreen sin await previo y activa estado en webkitbeginfullscreen", async () => {
    const doc = makeFakeDoc();
    let containerAttempts = 0;
    const changes: boolean[] = [];
    const video = makeFakeVideo({
      webkitEnterFullscreen() {
        video.enterCalls += 1;
        // Simula iOS Safari: no cambia webkitDisplayingFullscreen síncronamente hasta webkitbeginfullscreen.
      },
    });
    const adapter = createFullscreenAdapter({
      container: {
        requestFullscreen: async () => {
          containerAttempts += 1;
        },
      },
      video,
      doc,
      nav: { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)" },
      onChange: (active) => changes.push(active),
    });

    const result = await adapter.enter();
    assert.deepEqual(result, { ok: true, mode: "video" });
    assert.equal(containerAttempts, 0, "en iOS no debe esperar a container.requestFullscreen()");
    assert.equal(video.enterCalls, 1);
    assert.equal(adapter.isActive(), false, "no asume éxito síncrono antes de webkitbeginfullscreen");
    assert.deepEqual(changes, []);

    video.emit("webkitbeginfullscreen");
    assert.equal(adapter.isActive(), true);
    assert.deepEqual(changes, [true]);

    video.emit("webkitendfullscreen");
    assert.equal(adapter.isActive(), false);
    assert.deepEqual(changes, [true, false]);
    adapter.destroy();
  });
});
