import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  createFullscreenAdapter,
  detectFullscreenSupport,
  restoreAfterFullscreenExit,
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

  it("P2.2: pausa transitoria de Safari al pulsar X (< 1 s antes de webkitendfullscreen) reanuda; pausa deliberada (>= 1 s) se respeta", async () => {
    // Caso A: Safari dispara pause justo antes de webkitendfullscreen al pulsar X sin haber pausado el usuario.
    {
      let clockMs = 10_000;
      const doc = makeFakeDoc();
      const notices: string[] = [];
      const video = makeFakeVideo({ paused: false });
      const adapter = createFullscreenAdapter({
        container: {},
        video,
        doc,
        now: () => clockMs,
        postExitResumeDelayMs: 0,
        onResumeBlocked: (msg) => notices.push(msg),
      });

      await adapter.enter();
      video.webkitDisplayingFullscreen = true;
      video.webkitPresentationMode = "fullscreen";
      video.paused = true;
      video.emit("pause");
      clockMs += 120;
      video.webkitDisplayingFullscreen = false;
      video.webkitPresentationMode = "inline";
      video.emit("webkitendfullscreen");

      assert.equal(adapter.isActive(), false);
      assert.equal(video.playCalls, 1, "la pausa automática de cierre de Safari debe reanudar inline");
      assert.equal(notices.length, 0);
      adapter.destroy();
    }

    // Caso A2: doble pause tardío de iOS AVFullScreenViewController con scheduler determinista.
    // 1) webkitendfullscreen reanuda (playCalls = 1, paused = false).
    // 2) El primer timer (160 ms) corre mientras el vídeo sigue reproduciendo (playCalls sigue en 1).
    // 3) Después del primer timer llega el segundo pause de iOS (paused = true).
    // 4) El timer de seguimiento (400 ms) lo detecta y reanuda (playCalls = 2).
    {
      let clockMs = 10_000;
      let nextTimerId = 1;
      const pendingTimers = new Map<number, { fireAt: number; fn: () => void }>();
      const scheduleTimer = (fn: () => void, ms: number) => {
        const id = nextTimerId++;
        pendingTimers.set(id, { fireAt: clockMs + ms, fn });
        return id as unknown as ReturnType<typeof setTimeout>;
      };
      const cancelTimer = (handle: ReturnType<typeof setTimeout>) => {
        pendingTimers.delete(handle as unknown as number);
      };
      const advanceBy = (deltaMs: number) => {
        const target = clockMs + deltaMs;
        while (true) {
          let earliestId: number | null = null;
          let earliestTime = Number.POSITIVE_INFINITY;
          for (const [id, entry] of pendingTimers.entries()) {
            if (entry.fireAt <= target && entry.fireAt < earliestTime) {
              earliestId = id;
              earliestTime = entry.fireAt;
            }
          }
          if (earliestId === null) break;
          const entry = pendingTimers.get(earliestId)!;
          pendingTimers.delete(earliestId);
          clockMs = entry.fireAt;
          entry.fn();
        }
        clockMs = target;
      };

      const doc = makeFakeDoc();
      const video = makeFakeVideo({ paused: false });
      const adapter = createFullscreenAdapter({
        container: {},
        video,
        doc,
        now: () => clockMs,
        scheduleTimer,
        cancelTimer,
        postExitResumeDelayMs: 160,
      });

      await adapter.enter();
      video.webkitDisplayingFullscreen = true;
      video.webkitPresentationMode = "fullscreen";
      video.paused = true;
      video.emit("pause");
      clockMs += 80;
      video.webkitDisplayingFullscreen = false;
      video.webkitPresentationMode = "inline";
      video.emit("webkitendfullscreen");

      assert.equal(video.playCalls, 1);
      assert.equal(video.paused, false);
      assert.equal(pendingTimers.size, 2, "deben programarse ambos timers (160 ms y 400 ms)");

      // Avanza el primer timer (160 ms) mientras el vídeo sigue reproduciendo: no vuelve a llamar play().
      advanceBy(160);
      assert.equal(video.playCalls, 1);
      assert.equal(pendingTimers.size, 1, "debe quedar pendiente el timer de seguimiento de 400 ms");

      // A los 220 ms (tras el primer timer), iOS dispara el segundo pause tardío.
      advanceBy(60);
      video.paused = true;
      assert.equal(video.playCalls, 1);

      // Al llegar a 400 ms, el seguimiento detecta la pausa tardía y reanuda.
      advanceBy(180);
      assert.equal(video.playCalls, 2, "el timer de seguimiento de 400 ms debe capturar la pausa tardía");
      assert.equal(video.paused, false);
      assert.equal(pendingTimers.size, 0);

      // Además, si el usuario pausa manualmente antes de los 400 ms, ambos timers se cancelan y no reanuda.
      await adapter.enter();
      video.webkitDisplayingFullscreen = true;
      video.webkitPresentationMode = "fullscreen";
      video.paused = true;
      video.emit("pause");
      clockMs += 80;
      video.webkitDisplayingFullscreen = false;
      video.webkitPresentationMode = "inline";
      video.emit("webkitendfullscreen");
      assert.equal(video.playCalls, 3);
      advanceBy(160);
      adapter.markManualPause();
      video.paused = true;
      assert.equal(pendingTimers.size, 0);
      advanceBy(300);
      assert.equal(video.playCalls, 3, "markManualPause debe cancelar el seguimiento de 400 ms");
      adapter.destroy();
    }

    // Caso B1: exactamente 1000 ms (límite inferior de pausa deliberada) -> NO fuerza play().
    {
      let clockMs = 10_000;
      const doc = makeFakeDoc();
      const notices: string[] = [];
      const video = makeFakeVideo({ paused: false });
      const adapter = createFullscreenAdapter({
        container: {},
        video,
        doc,
        now: () => clockMs,
        postExitResumeDelayMs: 0,
        onResumeBlocked: (msg) => notices.push(msg),
      });

      await adapter.enter();
      video.webkitDisplayingFullscreen = true;
      video.webkitPresentationMode = "fullscreen";
      video.paused = true;
      video.emit("pause");
      clockMs += 1_000;
      video.webkitDisplayingFullscreen = false;
      video.webkitPresentationMode = "inline";
      video.emit("webkitendfullscreen");

      assert.equal(adapter.isActive(), false);
      assert.equal(video.playCalls, 0, "una pausa de exactamente 1000 ms debe respetarse sin llamar a play()");
      assert.equal(notices.length, 1);
      assert.match(notices[0] ?? "", /pausado/i);
      adapter.destroy();
    }

    // Caso B2: el usuario pausa deliberadamente dentro de fullscreen y sale tras > 1 s -> NO fuerza play().
    {
      let clockMs = 10_000;
      const doc = makeFakeDoc();
      const notices: string[] = [];
      const video = makeFakeVideo({ paused: false });
      const adapter = createFullscreenAdapter({
        container: {},
        video,
        doc,
        now: () => clockMs,
        postExitResumeDelayMs: 0,
        onResumeBlocked: (msg) => notices.push(msg),
      });

      await adapter.enter();
      video.webkitDisplayingFullscreen = true;
      video.webkitPresentationMode = "fullscreen";
      video.paused = true;
      video.emit("pause");
      clockMs += 1_500;
      video.webkitDisplayingFullscreen = false;
      video.webkitPresentationMode = "inline";
      video.emit("webkitendfullscreen");

      assert.equal(adapter.isActive(), false);
      assert.equal(video.playCalls, 0);
      assert.equal(notices.length, 1);
      assert.match(notices[0] ?? "", /pausado/i);
      adapter.destroy();
    }

    // Caso C: salida de fullscreen estándar en contenedor (p. ej. Safari macOS) que pausa al salir -> reanuda.
    {
      const doc = makeFakeDoc();
      const video = makeFakeVideo({ paused: false });
      const container = {
        requestFullscreen: async () => {
          doc.fullscreenElement = {} as Element;
          doc.emit("fullscreenchange");
        },
      };
      const adapter = createFullscreenAdapter({
        container,
        video,
        doc,
        postExitResumeDelayMs: 0,
      });

      await adapter.enter();
      video.paused = true;
      doc.fullscreenElement = null;
      doc.emit("fullscreenchange");

      assert.equal(adapter.isActive(), false);
      assert.equal(video.playCalls, 1);
      adapter.destroy();
    }
  });

  it("iOS salida: pausa de transición tras webkitpresentationmodechanged=inline, webkitDisplayingFullscreen=false o exit() sí reanuda", async () => {
    // Caso 1: WebKit anuncia webkitpresentationmodechanged -> "inline" antes de disparar pause y webkitendfullscreen.
    {
      const doc = makeFakeDoc();
      let syncs = 0;
      const video = makeFakeVideo({ paused: false });
      const adapter = createFullscreenAdapter({
        container: {},
        video,
        doc,
        postExitResumeDelayMs: 0,
        onPlaybackSync: () => {
          syncs += 1;
        },
      });

      await adapter.enter();
      video.webkitDisplayingFullscreen = true;
      video.webkitPresentationMode = "fullscreen";
      video.emit("webkitbeginfullscreen");

      video.webkitPresentationMode = "inline";
      video.emit("webkitpresentationmodechanged");
      video.paused = true;
      video.emit("pause");
      video.webkitDisplayingFullscreen = false;
      video.emit("webkitendfullscreen");
      await new Promise((resolve) => setTimeout(resolve, 0));

      assert.equal(adapter.isActive(), false);
      assert.equal(video.playCalls, 1);
      assert.ok(syncs >= 1);
      adapter.destroy();
    }

    // Caso 2: WebKit pone webkitDisplayingFullscreen = false antes de disparar pause y webkitendfullscreen.
    {
      const doc = makeFakeDoc();
      const video = makeFakeVideo({ paused: false });
      const adapter = createFullscreenAdapter({
        container: {},
        video,
        doc,
        postExitResumeDelayMs: 0,
      });

      await adapter.enter();
      video.webkitDisplayingFullscreen = false;
      video.paused = true;
      video.emit("pause");
      video.emit("webkitendfullscreen");

      assert.equal(video.playCalls, 1);
      adapter.destroy();
    }

    // Caso 3: salida iniciada por adapter.exit() donde Safari dispara pause antes de webkitendfullscreen.
    {
      const doc = makeFakeDoc();
      const video = makeFakeVideo({
        paused: false,
        webkitExitFullscreen() {
          video.exitCalls += 1;
          // Safari todavía reporta webkitDisplayingFullscreen = true mientras dispara pause al salir.
          video.paused = true;
          video.emit("pause");
        },
      });
      const adapter = createFullscreenAdapter({
        container: {},
        video,
        doc,
        postExitResumeDelayMs: 0,
      });

      await adapter.enter();
      video.webkitDisplayingFullscreen = true;
      await adapter.exit();
      video.webkitDisplayingFullscreen = false;
      video.emit("webkitendfullscreen");

      assert.equal(video.playCalls, 1);
      adapter.destroy();
    }

    // Caso 4 (señales contradictorias): webkitDisplayingFullscreen = false prevalece sobre webkitPresentationMode = "fullscreen".
    {
      const doc = makeFakeDoc();
      const video = makeFakeVideo({ paused: false });
      const adapter = createFullscreenAdapter({
        container: {},
        video,
        doc,
        postExitResumeDelayMs: 0,
      });

      await adapter.enter();
      video.webkitDisplayingFullscreen = true;
      video.webkitPresentationMode = "fullscreen";
      video.emit("webkitbeginfullscreen");

      // WebKit ya bajó webkitDisplayingFullscreen a false aunque webkitPresentationMode siga rezagado en "fullscreen".
      video.webkitDisplayingFullscreen = false;
      video.paused = true;
      video.emit("pause");
      video.webkitPresentationMode = "inline";
      video.emit("webkitendfullscreen");

      assert.equal(adapter.isActive(), false);
      assert.equal(video.playCalls, 1);
      adapter.destroy();
    }

    // Caso 5 (señales contradictorias): webkitPresentationMode = "inline" prevalece sobre webkitDisplayingFullscreen = true.
    {
      const doc = makeFakeDoc();
      const video = makeFakeVideo({ paused: false });
      const adapter = createFullscreenAdapter({
        container: {},
        video,
        doc,
        postExitResumeDelayMs: 0,
      });

      await adapter.enter();
      video.webkitDisplayingFullscreen = true;
      video.webkitPresentationMode = "fullscreen";
      video.emit("webkitbeginfullscreen");

      // WebKit ya pasó webkitPresentationMode a "inline" aunque webkitDisplayingFullscreen siga rezagado en true.
      video.webkitPresentationMode = "inline";
      video.paused = true;
      video.emit("pause");
      video.emit("webkitendfullscreen");

      assert.equal(adapter.isActive(), false);
      assert.equal(video.playCalls, 1);
      adapter.destroy();
    }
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

  it("iOS webkitendfullscreen: mantiene playsinline, corrige webkitDisplayingFullscreen rezagado y dispara onExit/onPlaybackSync", async () => {
    const doc = makeFakeDoc();
    const attrs = new Map<string, string>();
    const exits: string[] = [];
    let syncs = 0;
    const changes: boolean[] = [];

    const video = makeFakeVideo({
      paused: false,
      playsInline: false,
      setAttribute(name: string, value: string) {
        attrs.set(name, value);
      },
    });

    const adapter = createFullscreenAdapter({
      container: {},
      video,
      doc,
      nav: { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)" },
      postExitResumeDelayMs: 0,
      onChange: (active) => changes.push(active),
      onExit: (reason) => exits.push(reason),
      onPlaybackSync: () => {
        syncs += 1;
      },
    });

    assert.equal(video.playsInline, true);
    assert.equal(attrs.get("playsinline"), "");
    assert.equal(attrs.get("webkit-playsinline"), "");

    // Entrada nativa sin pasar por adapter.enter() (p. ej. gesto directo de Safari).
    video.webkitDisplayingFullscreen = true;
    video.emit("webkitbeginfullscreen");
    assert.equal(adapter.isActive(), true);

    // Simula WebKit donde webkitDisplayingFullscreen tarda un tick en pasar a false al disparar webkitendfullscreen.
    video.paused = true;
    video.emit("webkitendfullscreen");
    await new Promise((resolve) => setTimeout(resolve, 0));

    assert.equal(adapter.isActive(), false);
    assert.equal(changes.at(-1), false);
    assert.deepEqual(exits, ["video"]);
    assert.equal(video.playCalls, 1);
    assert.ok(syncs >= 1);
    adapter.destroy();
  });

  it("iOS: si el usuario pausa dentro de fullscreen y luego reanuda antes de salir, webkitendfullscreen vuelve a reproducir", async () => {
    const doc = makeFakeDoc();
    const video = makeFakeVideo({ paused: false });
    const adapter = createFullscreenAdapter({
      container: {},
      video,
      doc,
      postExitResumeDelayMs: 0,
    });

    await adapter.enter();
    video.webkitDisplayingFullscreen = true;
    video.paused = true;
    video.emit("pause");

    // El usuario vuelve a pulsar Play dentro de fullscreen.
    video.paused = false;
    video.emit("playing");

    // Sale de fullscreen y Safari pausa en la transición -> debe reanudar.
    video.webkitDisplayingFullscreen = false;
    video.paused = true;
    video.emit("webkitendfullscreen");

    assert.equal(video.playCalls, 1);
    adapter.destroy();
  });

  it("iOS: si Safari pausa el vídeo inline un instante después de webkitendfullscreen, reintenta reanudar o avisa", async () => {
    const doc = makeFakeDoc();
    let syncs = 0;
    const video = makeFakeVideo({ paused: false });
    const adapter = createFullscreenAdapter({
      container: {},
      video,
      doc,
      postExitResumeDelayMs: 15,
      onPlaybackSync: () => {
        syncs += 1;
      },
    });

    await adapter.enter();
    video.webkitDisplayingFullscreen = false;
    // Justo en webkitendfullscreen sigue sin pausar; un instante después iOS lo pausa.
    video.paused = false;
    video.emit("webkitendfullscreen");
    assert.equal(video.playCalls, 0);

    video.paused = true;
    await new Promise((resolve) => setTimeout(resolve, 35));

    assert.equal(video.playCalls, 1);
    assert.ok(syncs >= 2);
    adapter.destroy();
  });

  it("postExitTimer se cancela ante pausa manual, reentrada a fullscreen, destroy() y cambio de fuente", async () => {
    // 1. Pausa manual durante la ventana postExitTimer -> no reanuda.
    {
      const doc = makeFakeDoc();
      const video = makeFakeVideo({ paused: false });
      const adapter = createFullscreenAdapter({ container: {}, video, doc, postExitResumeDelayMs: 25 });
      await adapter.enter();
      video.webkitDisplayingFullscreen = false;
      video.paused = false;
      video.emit("webkitendfullscreen");
      adapter.markManualPause();
      video.paused = true;
      await new Promise((resolve) => setTimeout(resolve, 45));
      assert.equal(video.playCalls, 0);
      adapter.destroy();
    }

    // 2. Nueva entrada en fullscreen durante la ventana postExitTimer -> no fuerza play inline.
    {
      const doc = makeFakeDoc();
      const video = makeFakeVideo({ paused: false });
      const adapter = createFullscreenAdapter({ container: {}, video, doc, postExitResumeDelayMs: 25 });
      await adapter.enter();
      video.webkitDisplayingFullscreen = false;
      video.paused = false;
      video.emit("webkitendfullscreen");
      await adapter.enter();
      video.paused = true;
      await new Promise((resolve) => setTimeout(resolve, 45));
      assert.equal(video.playCalls, 0);
      adapter.destroy();
    }

    // 3. destroy() durante la ventana postExitTimer -> no ejecuta play().
    {
      const doc = makeFakeDoc();
      const video = makeFakeVideo({ paused: false });
      const adapter = createFullscreenAdapter({ container: {}, video, doc, postExitResumeDelayMs: 25 });
      await adapter.enter();
      video.webkitDisplayingFullscreen = false;
      video.paused = false;
      video.emit("webkitendfullscreen");
      adapter.destroy();
      video.paused = true;
      await new Promise((resolve) => setTimeout(resolve, 45));
      assert.equal(video.playCalls, 0);
    }

    // 4. Cambio de fuente (cancelPendingResume) durante la ventana postExitTimer -> no ejecuta play().
    {
      const doc = makeFakeDoc();
      const video = makeFakeVideo({ paused: false });
      const adapter = createFullscreenAdapter({ container: {}, video, doc, postExitResumeDelayMs: 25 });
      await adapter.enter();
      video.webkitDisplayingFullscreen = false;
      video.paused = false;
      video.emit("webkitendfullscreen");
      adapter.cancelPendingResume();
      video.paused = true;
      await new Promise((resolve) => setTimeout(resolve, 45));
      assert.equal(video.playCalls, 0);
      adapter.destroy();
    }
  });

  it("restoreAfterFullscreenExit devuelve el reproductor al viewport y restaura foco solo sin robarlo a otro control", () => {
    let scrolled = 0;
    let focusedOptions: FocusOptions | undefined;
    const body = { tagName: "BODY" };

    // Caso 1: reproductor desplazado fuera del viewport y foco perdido en body -> scrollIntoView + focus(preventScroll).
    restoreAfterFullscreenExit({
      stage: {
        scrollIntoView: () => {
          scrolled += 1;
        },
      },
      frame: {
        getBoundingClientRect: () => ({ top: -120, bottom: 180, height: 300 }),
      },
      focusTarget: {
        hidden: false,
        disabled: false,
        focus: (opts) => {
          focusedOptions = opts;
        },
      },
      activeElement: body,
      docBody: body,
      viewportHeight: 800,
      dialogOpen: false,
    });
    assert.equal(scrolled, 1);
    assert.deepEqual(focusedOptions, { preventScroll: true });

    // Caso 2: reproductor ya visible y diálogo abierto -> no desplaza ni roba foco al diálogo.
    let focusedWhileDialog = false;
    restoreAfterFullscreenExit({
      stage: {
        scrollIntoView: () => {
          scrolled += 1;
        },
      },
      frame: {
        getBoundingClientRect: () => ({ top: 64, bottom: 364, height: 300 }),
      },
      focusTarget: {
        hidden: false,
        disabled: false,
        focus: () => {
          focusedWhileDialog = true;
        },
      },
      activeElement: body,
      docBody: body,
      viewportHeight: 800,
      dialogOpen: true,
    });
    assert.equal(scrolled, 1);
    assert.equal(focusedWhileDialog, false);

    // Caso 3: botón de fullscreen oculto por estado responsive/sin soporte -> no intenta enfocarlo.
    let focusedHiddenButton = false;
    restoreAfterFullscreenExit({
      stage: { scrollIntoView: () => undefined },
      frame: { getBoundingClientRect: () => ({ top: 64, bottom: 364, height: 300 }) },
      focusTarget: {
        hidden: true,
        disabled: false,
        focus: () => {
          focusedHiddenButton = true;
        },
      },
      activeElement: body,
      docBody: body,
      viewportHeight: 800,
    });
    assert.equal(focusedHiddenButton, false);

    // Caso 4: usuario ya interactuando con otro control (p. ej. buscador o lista de canales) -> NO roba foco.
    const searchInput = { tagName: "INPUT" };
    let stoleFocusFromOtherControl = false;
    restoreAfterFullscreenExit({
      stage: { scrollIntoView: () => undefined },
      frame: { getBoundingClientRect: () => ({ top: 64, bottom: 364, height: 300 }) },
      focusTarget: {
        hidden: false,
        disabled: false,
        focus: () => {
          stoleFocusFromOtherControl = true;
        },
      },
      activeElement: searchInput,
      docBody: body,
      viewportHeight: 800,
    });
    assert.equal(stoleFocusFromOtherControl, false);
  });
});
