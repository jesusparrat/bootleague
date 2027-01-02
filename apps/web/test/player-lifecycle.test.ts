import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { emptyCatalog, addChannel } from "@bootleague/domain";
import {
  ApiError,
  createApi,
  OPEN_SESSION_TIMEOUT_MS,
  type Api,
  type SessionTelemetry,
} from "../src/api.ts";
import { createAppState } from "../src/app-state.ts";
import { MANIFEST_DEADLINE_MS } from "../src/manifest-wait.ts";
import { handlePlaybackFailure } from "../src/playback-controller.ts";
import {
  classifyOpenError,
  createPlayer,
  HLS_STARTUP_TIMEOUT_MS,
  type PlayerFailure,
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

const origWindow = globalThis.window;
const origDocument = globalThis.document;
const origFetch = globalThis.fetch;

let fakeDoc: FakeEventTarget & { hidden: boolean };
let fakeWin: FakeEventTarget & {
  setTimeout: typeof setTimeout;
  clearTimeout: typeof clearTimeout;
  setInterval: typeof setInterval;
  clearInterval: typeof clearInterval;
  MediaSource?: unknown;
};

beforeEach(() => {
  fakeDoc = Object.assign(new FakeEventTarget(), { hidden: false });
  fakeWin = Object.assign(new FakeEventTarget(), {
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    setInterval: globalThis.setInterval.bind(globalThis),
    clearInterval: globalThis.clearInterval.bind(globalThis),
    MediaSource: class {},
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

function makeApi(overrides: Partial<Api> = {}): Api {
  return {
    catalog: async () => emptyCatalog(),
    me: async () => ({ role: "admin", deviceId: "d1" }),
    open: async () => ({
      sessionId: "sess-1",
      playbackId: "pb-1",
      manifestUrl: "/v1/hls/sess-1/index.m3u8",
    }),
    release: async () => undefined,
    sessionStat: async () => ({ available: false, stat: null, statError: null }),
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
    clearHlsAuth: async () => undefined,
    ...overrides,
  };
}

describe("ciclo de vida del reproductor y errores de apertura", () => {
  it("sincroniza playing, pause, waiting, stalled y ended desde el elemento video", async () => {
    delete fakeWin.MediaSource;
    const video = new FakeVideo();
    const states: PlayerState[] = [];
    const api = makeApi();
    const player = createPlayer(
      video as unknown as HTMLVideoElement,
      api,
      "tok",
      (s) => states.push(s),
    );

    await player.play("a".repeat(40), "Canal prueba");
    video.paused = false;
    video.dispatch("playing");
    assert.equal(states.at(-1)?.phase, "playing");

    video.paused = true;
    video.dispatch("pause");
    assert.equal(states.at(-1)?.phase, "paused");

    video.paused = false;
    video.dispatch("waiting");
    assert.equal(states.at(-1)?.phase, "buffering");

    video.dispatch("playing");
    assert.equal(states.at(-1)?.phase, "playing");

    video.dispatch("stalled");
    assert.equal(states.at(-1)?.phase, "buffering");

    video.ended = true;
    video.dispatch("ended");
    assert.equal(states.at(-1)?.phase, "ended");

    await player.destroy();
  });

  it("invokeFatal() preserva mensaje y telemetría en onFatal(failure)", async () => {
    delete fakeWin.MediaSource;
    const video = new FakeVideo();
    const telemetry: SessionTelemetry = {
      peers: 3,
      speedDown: 512,
      speedUp: 64,
      downloaded: 1024,
      status: "dl",
    };
    const failures: PlayerFailure[] = [];
    const api = makeApi({
      sessionStat: async () => ({ available: true, stat: telemetry, statError: null }),
    });
    globalThis.fetch = async () => new Response("no listo", { status: 503 });

    const player = createPlayer(
      video as unknown as HTMLVideoElement,
      api,
      "tok",
      () => undefined,
      {
        onFatal: (failure) => failures.push(failure),
      },
    );

    // Forzamos aborto rápido vía stop no; usamos ruta de manifest inválida? No,
    // para pasar por invokeFatal con telemetría usamos fallo de video tras recarga única.
    globalThis.fetch = async () =>
      new Response("#EXTM3U\n#EXTINF:2,\nseg.ts\n", { status: 200 });
    await player.play("a".repeat(40), "Canal telemetría");
    await new Promise((resolve) => setTimeout(resolve, 10));

    // Primer error dispara recarga única; segundo dispara invokeFatal.
    video.dispatch("error");
    await new Promise((resolve) => setTimeout(resolve, 10));
    video.dispatch("error");
    await new Promise((resolve) => setTimeout(resolve, 20));

    assert.equal(failures.length, 1);
    assert.equal(failures[0]?.kind, "stream");
    assert.match(failures[0]?.message ?? "", /no ha podido abrir el directo/i);
    assert.deepEqual(failures[0]?.telemetry, telemetry);
    await player.destroy();
  });

  it("libera la sesión abierta si falla import('hls.js')", async () => {
    const video = new FakeVideo();
    const released: Array<[string, string]> = [];
    const failures: PlayerFailure[] = [];
    const api = makeApi({
      release: async (sessionId, playbackId) => {
        released.push([sessionId, playbackId]);
      },
    });

    const player = createPlayer(
      video as unknown as HTMLVideoElement,
      api,
      "tok",
      () => undefined,
      {
        loadHls: async () => {
          throw new Error("chunk load failed");
        },
        onFatal: (failure) => failures.push(failure),
      },
    );

    await player.play("a".repeat(40), "Canal HLS");
    assert.deepEqual(released, [["sess-1", "pb-1"]]);
    assert.equal(failures.length, 1);
    assert.match(failures[0]?.message ?? "", /chunk load failed/);
    await player.destroy();
  });

  it("errores 401 y 429 al abrir canal no marcan health=false y 401 devuelve a acceso", async () => {
    const added = addChannel(emptyCatalog(), { name: "Canal 1", acestreamId: "a".repeat(40) });
    const state = createAppState();
    state.catalog = added.catalog;
    state.activeChannelId = added.channel.id;
    state.activeSourceId = added.source.id;

    const healthReports: boolean[] = [];
    const unauthorizedMessages: string[] = [];
    const api = makeApi({
      reportSourceHealth: async (_id, ok) => {
        healthReports.push(ok);
        return { source: added.source };
      },
    });
    state.api = api;

    const ui = {
      renderList: () => undefined,
      renderStage: () => undefined,
      onUnauthorized: (msg: string) => unauthorizedMessages.push(msg),
    };

    // Caso 429 rate limit
    await handlePlaybackFailure(state, ui, {
      kind: "rate_limit",
      status: 429,
      message: "Demasiadas aperturas de sesión.",
      telemetry: null,
    });
    assert.deepEqual(healthReports, []);
    assert.equal(state.playerState.phase, "error");
    assert.equal(state.playerState.message, "Demasiadas aperturas de sesión.");
    assert.equal(unauthorizedMessages.length, 0);

    // Caso 401 no autorizado
    await handlePlaybackFailure(state, ui, {
      kind: "auth",
      status: 401,
      message: "Tu sesión ha caducado o no es válida. Vuelve a entrar.",
      telemetry: null,
    });
    assert.deepEqual(healthReports, []);
    assert.equal(unauthorizedMessages.length, 1);
    assert.match(unauthorizedMessages[0] ?? "", /caducado/i);

    // También comprobamos que ApiError 401 / 429 desde player.play emite kind auth / rate_limit
    const video = new FakeVideo();
    const emitted: PlayerFailure[] = [];
    const p401 = createPlayer(
      video as unknown as HTMLVideoElement,
      makeApi({
        open: async () => {
          throw new ApiError("No autorizado.", 401);
        },
      }),
      "tok",
      () => undefined,
      { onFatal: (f) => emitted.push(f) },
    );
    await p401.play("a".repeat(40), "Canal 1");
    assert.equal(emitted[0]?.kind, "auth");
    await p401.destroy();

    const p429 = createPlayer(
      video as unknown as HTMLVideoElement,
      makeApi({
        open: async () => {
          throw new ApiError("Cuota alcanzada.", 429);
        },
      }),
      "tok",
      () => undefined,
      { onFatal: (f) => emitted.push(f) },
    );
    await p429.play("a".repeat(40), "Canal 1");
    assert.equal(emitted[1]?.kind, "rate_limit");
    await p429.destroy();
  });

  it("P1.2: errores fatales HLS.js 401, 403 y 429 se clasifican sin marcar health=false y 401 cierra sesión", async () => {
    const listeners = new Map<string, (...args: unknown[]) => void>();
    class FakeHls {
      static isSupported() {
        return true;
      }
      static Events = {
        MANIFEST_PARSED: "manifestParsed",
        FRAG_BUFFERED: "fragBuffered",
        ERROR: "error",
      };
      on(event: string, fn: (...args: unknown[]) => void) {
        listeners.set(event, fn);
      }
      loadSource() { /* noop */ }
      attachMedia() { /* noop */ }
      destroy() { /* noop */ }
      startLoad() { /* noop */ }
      recoverMediaError() { /* noop */ }
    }

    const added = addChannel(emptyCatalog(), { name: "Canal HLS", acestreamId: "a".repeat(40) });
    const state = createAppState();
    state.catalog = added.catalog;
    state.activeChannelId = added.channel.id;
    state.activeSourceId = added.source.id;
    const healthReports: boolean[] = [];
    const unauth: string[] = [];
    state.api = makeApi({
      reportSourceHealth: async (_id, ok) => {
        healthReports.push(ok);
        return { source: added.source };
      },
    });
    const ui = {
      renderList: () => undefined,
      renderStage: () => undefined,
      onUnauthorized: (msg: string) => unauth.push(msg),
    };

    for (const [code, expectedKind] of [
      [403, "forbidden"],
      [429, "rate_limit"],
      [401, "auth"],
    ] as const) {
      listeners.clear();
      const video = new FakeVideo();
      const failures: PlayerFailure[] = [];
      const player = createPlayer(
        video as unknown as HTMLVideoElement,
        state.api,
        "tok",
        () => undefined,
        {
          loadHls: async () => ({ default: FakeHls as never }),
          onFatal: (failure) => failures.push(failure),
        },
      );
      await player.play("a".repeat(40), "Canal HLS");
      listeners.get("error")?.("error", {
        type: "networkError",
        fatal: true,
        response: { code },
      });
      await new Promise((resolve) => setTimeout(resolve, 10));

      assert.equal(failures.length, 1);
      assert.equal(failures[0]?.kind, expectedKind);
      assert.equal(failures[0]?.status, code);
      await handlePlaybackFailure(state, ui, failures[0]);
      await player.destroy();
    }

    assert.deepEqual(healthReports, []);
    assert.equal(unauth.length, 1);
  });

  it("P2.3: evento pause atrasado al cambiar de canal A a B no pone B en pausa", async () => {
    delete fakeWin.MediaSource;
    const video = new FakeVideo();
    const states: PlayerState[] = [];
    let openCount = 0;
    const api = makeApi({
      open: async () => {
        openCount += 1;
        return {
          sessionId: `sess-${openCount}`,
          playbackId: `pb-${openCount}`,
          manifestUrl: `/v1/hls/sess-${openCount}/index.m3u8`,
        };
      },
    });
    const player = createPlayer(
      video as unknown as HTMLVideoElement,
      api,
      "tok",
      (s) => states.push(s),
    );

    await player.play("a".repeat(40), "Canal A");
    video.paused = false;
    video.dispatch("playing");

    // Cambiamos a Canal B: durante el cambio releaseCurrent pausa el video.
    const switchPromise = player.play("b".repeat(40), "Canal B");
    video.dispatch("pause");
    await switchPromise;

    video.paused = false;
    video.dispatch("playing");
    assert.equal(states.at(-1)?.phase, "playing");
    await player.destroy();
  });

  it("P2.4: destroy() limpia MediaSession solo si la instancia sigue siendo propietaria activa", async () => {
    delete fakeWin.MediaSource;
    const origNav = Object.getOwnPropertyDescriptor(globalThis, "navigator");
    const handlers = new Map<string, unknown>();
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: {
        mediaSession: {
          metadata: null,
          setActionHandler(action: string, fn: unknown) {
            handlers.set(action, fn);
          },
        },
      },
    });
    try {
      const video = new FakeVideo();
      const api = makeApi();
      const p1 = createPlayer(video as unknown as HTMLVideoElement, api, "t1", () => undefined);
      const p2 = createPlayer(video as unknown as HTMLVideoElement, api, "t2", () => undefined);

      await p1.play("a".repeat(40), "Canal 1");
      assert.equal(typeof handlers.get("play"), "function");

      await p2.play("b".repeat(40), "Canal 2");
      const p2Play = handlers.get("play");
      assert.equal(typeof p2Play, "function");

      // Destruir p1 NO debe limpiar los handlers de p2.
      await p1.destroy();
      assert.equal(handlers.get("play"), p2Play);

      // Destruir p2 SÍ limpia los handlers.
      await p2.destroy();
      assert.equal(handlers.get("play"), null);
      assert.equal(handlers.get("pause"), null);
      assert.equal(handlers.get("stop"), null);
    } finally {
      if (origNav) Object.defineProperty(globalThis, "navigator", origNav);
    }
  });

  it("pause atrasado de A tras activar generación de B (antes de playing o con video.paused=false) no pausa B", async () => {
    delete fakeWin.MediaSource;
    const video = new FakeVideo();
    const states: PlayerState[] = [];
    let openCount = 0;
    const api = makeApi({
      open: async () => {
        openCount += 1;
        return {
          sessionId: `sess-${openCount}`,
          playbackId: `pb-${openCount}`,
          manifestUrl: `/v1/hls/sess-${openCount}/index.m3u8`,
        };
      },
    });
    const player = createPlayer(
      video as unknown as HTMLVideoElement,
      api,
      "tok",
      (s) => states.push(s),
    );

    await player.play("a".repeat(40), "Canal A");
    video.paused = false;
    video.dispatch("playing");

    // Cambiamos a Canal B: su generación ya está activa y todavía no ha emitido 'playing'.
    await player.play("b".repeat(40), "Canal B");
    // Caso 1: pause atrasado de A con video.paused=true antes de que B emita 'playing'.
    video.paused = true;
    video.dispatch("pause");
    assert.notEqual(states.at(-1)?.phase, "paused");

    // Caso 2: B ya está reproduciendo (video.paused=false) y llega pause atrasado de A.
    video.paused = false;
    video.dispatch("playing");
    assert.equal(states.at(-1)?.phase, "playing");
    video.dispatch("pause");
    assert.equal(states.at(-1)?.phase, "playing");

    await player.destroy();
  });

  it("HLS.js corta el arranque tras startupTimeoutMs si no llega manifiesto ni primer fotograma", async () => {
    class HangingHls {
      static isSupported() {
        return true;
      }
      static Events = {
        MANIFEST_PARSED: "manifestParsed",
        FRAG_BUFFERED: "fragBuffered",
        ERROR: "error",
      };
      on() { /* noop */ }
      loadSource() { /* nunca emite MANIFEST_PARSED */ }
      attachMedia() { /* noop */ }
      destroy() { /* noop */ }
      startLoad() { /* noop */ }
      recoverMediaError() { /* noop */ }
    }

    const video = new FakeVideo();
    const failures: PlayerFailure[] = [];
    const released: Array<[string, string]> = [];
    const api = makeApi({
      release: async (sessionId, playbackId) => {
        released.push([sessionId, playbackId]);
      },
    });
    const player = createPlayer(
      video as unknown as HTMLVideoElement,
      api,
      "tok",
      () => undefined,
      {
        loadHls: async () => ({ default: HangingHls as never }),
        startupTimeoutMs: 60,
        onFatal: (failure) => failures.push(failure),
      },
    );

    await player.play("a".repeat(40), "Canal colgado");
    await new Promise((resolve) => setTimeout(resolve, 140));

    assert.equal(failures.length, 1);
    assert.equal(failures[0]?.kind, "timeout");
    assert.match(failures[0]?.message ?? "", /no ha respondido a tiempo/i);
    assert.deepEqual(released, [["sess-1", "pb-1"]]);
    await player.destroy();
  });

  it("HLS.js ante 503 de manifiesto en arranque reintenta hasta agotar el plazo y solo entonces hace failover", async () => {
    const listeners = new Map<string, (...args: unknown[]) => void>();
    let loadSourceCalls = 0;
    let startLoadCalls = 0;
    class PrebufferingStartupHls {
      static isSupported() {
        return true;
      }
      static Events = {
        MANIFEST_PARSED: "manifestParsed",
        FRAG_BUFFERED: "fragBuffered",
        ERROR: "error",
      };
      on(event: string, fn: (...args: unknown[]) => void) {
        listeners.set(event, fn);
      }
      loadSource() { loadSourceCalls += 1; }
      attachMedia() { /* noop */ }
      destroy() { /* noop */ }
      startLoad() { startLoadCalls += 1; }
      recoverMediaError() { /* noop */ }
    }

    const video = new FakeVideo();
    const failures: PlayerFailure[] = [];
    const player = createPlayer(
      video as unknown as HTMLVideoElement,
      makeApi(),
      "tok",
      () => undefined,
      {
        loadHls: async () => ({ default: PrebufferingStartupHls as never }),
        startupTimeoutMs: 140,
        onFatal: (failure) => failures.push(failure),
      },
    );

    await player.play("a".repeat(40), "Canal 503 prebuffer");
    assert.equal(loadSourceCalls, 1);

    // 503 buscando pares en arranque: NO debe escalar de inmediato a onFatal, debe reintentar loadSource.
    listeners.get("error")?.("error", {
      type: "networkError",
      details: "manifestLoadError",
      fatal: true,
      response: { code: 503 },
    });
    await new Promise((resolve) => setTimeout(resolve, 60));

    assert.equal(failures.length, 0);
    assert.ok(loadSourceCalls >= 2, `Se esperaba reintento de loadSource, hubo ${loadSourceCalls}`);
    assert.equal(startLoadCalls, 0);

    // Al agotarse el plazo de arranque, escala a onFatal con kind "timeout".
    await new Promise((resolve) => setTimeout(resolve, 160));
    assert.equal(failures.length, 1);
    assert.equal(failures[0]?.kind, "timeout");
    await player.destroy();
  });

  it("HLS.js ante 502 no recuperable en arranque escala de inmediato a onFatal con kind stream", async () => {
    const listeners = new Map<string, (...args: unknown[]) => void>();
    let loadSourceCalls = 0;
    class BrokenStartupHls {
      static isSupported() {
        return true;
      }
      static Events = {
        MANIFEST_PARSED: "manifestParsed",
        FRAG_BUFFERED: "fragBuffered",
        ERROR: "error",
      };
      on(event: string, fn: (...args: unknown[]) => void) {
        listeners.set(event, fn);
      }
      loadSource() { loadSourceCalls += 1; }
      attachMedia() { /* noop */ }
      destroy() { /* noop */ }
      startLoad() { /* noop */ }
      recoverMediaError() { /* noop */ }
    }

    const video = new FakeVideo();
    const failures: PlayerFailure[] = [];
    const player = createPlayer(
      video as unknown as HTMLVideoElement,
      makeApi(),
      "tok",
      () => undefined,
      {
        loadHls: async () => ({ default: BrokenStartupHls as never }),
        startupTimeoutMs: 500,
        onFatal: (failure) => failures.push(failure),
      },
    );

    await player.play("a".repeat(40), "Canal 502");
    listeners.get("error")?.("error", {
      type: "networkError",
      details: "manifestLoadError",
      fatal: true,
      response: { code: 502 },
    });
    await new Promise((resolve) => setTimeout(resolve, 20));

    assert.equal(loadSourceCalls, 1);
    assert.equal(failures.length, 1);
    assert.equal(failures[0]?.kind, "stream");
    assert.equal(failures[0]?.status, 502);
    await player.destroy();
  });

  it("classifyOpenError trata el timeout de apertura como timeout (failover) y no como fallo de red", () => {
    assert.equal(classifyOpenError(new ApiError("Tiempo agotado", 0, "timeout")), "timeout");
    assert.equal(classifyOpenError(new ApiError("Request Timeout", 408)), "timeout");
    assert.equal(classifyOpenError(new ApiError("Sin red", 0, "network")), "network");
    assert.equal(classifyOpenError(new TypeError("Failed to fetch")), "network");
    assert.equal(classifyOpenError(new ApiError("No auth", 401)), "auth");
    assert.equal(classifyOpenError(new ApiError("Prohibido", 403)), "forbidden");
    assert.equal(classifyOpenError(new ApiError("Cuota", 429)), "rate_limit");
    assert.equal(classifyOpenError(new ApiError("Motor", 503)), "stream");
  });

  it("api.open() rechaza con timeout y libera la sesión huérfana si el gateway termina creándola tarde", async () => {
    const releasedUrls: string[] = [];
    let resolveOpen!: (res: Response) => void;
    const openFetchPromise = new Promise<Response>((resolve) => {
      resolveOpen = resolve;
    });

    const api = createApi("secret-tok", {
      openTimeoutMs: 30,
      openHardAbortGraceMs: 300,
      fetch: async (input, init) => {
        if (input === "/v1/sessions" && init?.method === "POST") {
          return openFetchPromise;
        }
        if (init?.method === "DELETE" && input.startsWith("/v1/sessions/")) {
          releasedUrls.push(input);
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }
        return new Response("{}", { status: 404 });
      },
    });

    await assert.rejects(
      () => api.open("a".repeat(40)),
      (error: unknown) =>
        error instanceof ApiError && error.status === 0 && error.code === "timeout",
    );

    // El gateway responde tarde con la sesión recién creada: debe liberarse sola.
    resolveOpen(
      new Response(
        JSON.stringify({
          sessionId: "orphan-sess",
          playbackId: "orphan-pb",
          manifestUrl: "/v1/hls/orphan-sess/index.m3u8",
        }),
        { status: 201 },
      ),
    );
    await new Promise((resolve) => setTimeout(resolve, 30));

    assert.deepEqual(releasedUrls, ["/v1/sessions/orphan-sess/viewers/orphan-pb"]);
  });

  it("topes de arranque del cliente alineados con los 25 s del gateway (25-28 s)", () => {
    assert.ok(OPEN_SESSION_TIMEOUT_MS >= 25_000 && OPEN_SESSION_TIMEOUT_MS <= 28_000);
    assert.ok(MANIFEST_DEADLINE_MS >= 25_000 && MANIFEST_DEADLINE_MS <= 28_000);
    assert.ok(HLS_STARTUP_TIMEOUT_MS >= 25_000 && HLS_STARTUP_TIMEOUT_MS <= 28_000);
  });
});
