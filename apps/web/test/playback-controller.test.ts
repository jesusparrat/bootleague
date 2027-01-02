import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Channel, Source } from "@bootleague/domain";
import type { Api } from "../src/api.ts";
import { createAppState } from "../src/app-state.ts";
import { clearIncidents, getIncidentPlaybackRound, setIncidentPlaybackRound } from "../src/diagnostics.ts";
import { stageDiagnosisMessage } from "../src/diagnosis-copy.ts";
import { DIRECT_HLS_NOT_CONNECTED_MESSAGE } from "../src/playable-source.ts";
import {
  AUTO_FAILOVER_BUDGET_MESSAGE,
  formatSourceProgressLabel,
  handlePlaybackFailure,
  handlePlayerState,
  MAX_AUTO_FAILOVER_SOURCES,
  playSource,
  resetPlaybackRound,
  stopPlayback,
} from "../src/playback-controller.ts";
import { LAST_CHANNEL_KEY } from "../src/constants.ts";
import type { Player } from "../src/player.ts";

const CHANNEL: Channel = {
  id: "11111111-1111-4111-8111-111111111111",
  name: "Canal Demo",
  aliases: ["Canal Demo"],
  group: "Fútbol",
  broadcaster: null,
  sports: ["football"],
};

function makeSource(id: string, aceChar: string): Source {
  return {
    id,
    channelId: CHANNEL.id,
    acestreamId: aceChar.repeat(40),
    quality: "FHD",
    label: null,
    priority: 0,
    health: { checks: 0, ok: 0, lastOkAt: null },
  };
}

function directHlsSource(id: string): Source {
  return {
    id,
    channelId: CHANNEL.id,
    acestreamId: "",
    kind: "hls",
    hlsUrl: "https://example.test/x.m3u8",
    quality: null,
    label: null,
    priority: 1,
    health: { checks: 0, ok: 0, lastOkAt: null },
  };
}

describe("stopPlayback y carreras con stop() lento", () => {
  it("no borra un canal nuevo si stop() del canal anterior acaba tarde", async () => {
    const aceA = makeSource("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "a");
    const aceB = makeSource("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", "b");
    const channelB: Channel = { ...CHANNEL, id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", name: "Canal B" };
    aceB.channelId = channelB.id;

    let releaseStop: (() => void) | null = null;
    const stopPromise = new Promise<void>((resolve) => {
      releaseStop = resolve;
    });

    const state = createAppState();
    state.catalog = {
      version: 1,
      channels: [CHANNEL, channelB],
      sources: [aceA, aceB],
      events: [],
    };
    state.api = {
      reportSourceHealth: async () => null,
    } as unknown as Api;
    state.player = {
      play: async () => undefined,
      resume: async () => undefined,
      stop: async () => {
        await stopPromise;
      },
      destroy: async () => undefined,
      currentAce: () => null,
    } as Player;

    const ui = { renderList() {}, renderStage() {} };

    await playSource(state, ui, CHANNEL, aceA);
    assert.equal(state.activeChannelId, CHANNEL.id);
    state.playerState = { phase: "playing", message: "En directo", telemetry: null };

    const stopTask = stopPlayback(state, ui);
    await playSource(state, ui, channelB, aceB);
    assert.equal(state.activeChannelId, channelB.id);
    assert.equal(state.playerState.phase, "connecting");

    releaseStop?.();
    await stopTask;

    assert.equal(state.activeChannelId, channelB.id);
    assert.equal(state.activeSourceId, aceB.id);
    assert.notEqual(state.playerState.phase, "idle");
  });

  it("no borra continuar viendo si stop() acaba después de un nuevo playSource", async () => {
    const ace = makeSource("dddddddd-dddd-4ddd-8ddd-dddddddddddd", "d");
    let releaseStop: (() => void) | null = null;
    const stopPromise = new Promise<void>((resolve) => {
      releaseStop = resolve;
    });

    const state = createAppState();
    state.catalog = { version: 1, channels: [CHANNEL], sources: [ace], events: [] };
    state.player = {
      play: async () => undefined,
      resume: async () => undefined,
      stop: async () => {
        await stopPromise;
      },
      destroy: async () => undefined,
      currentAce: () => null,
    } as Player;
    const ui = { renderList() {}, renderStage() {} };

    await playSource(state, ui, CHANNEL, ace);
    const stopTask = stopPlayback(state, ui);
    await playSource(state, ui, CHANNEL, ace, { manual: false });
    releaseStop?.();
    await stopTask;

    assert.equal(state.activeChannelId, CHANNEL.id);
    assert.equal(state.activeSourceId, ace.id);
    assert.equal(state.playerState.phase, "connecting");
  });

  it("deja idle tras dos paradas seguidas sin reproducción intermedia", async () => {
    const ace = makeSource("eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", "e");
    const state = createAppState();
    state.catalog = { version: 1, channels: [CHANNEL], sources: [ace], events: [] };
    state.player = {
      play: async () => undefined,
      resume: async () => undefined,
      stop: async () => undefined,
      destroy: async () => undefined,
      currentAce: () => null,
    } as Player;
    const ui = { renderList() {}, renderStage() {} };

    await playSource(state, ui, CHANNEL, ace);
    await stopPlayback(state, ui);
    assert.equal(state.playerState.phase, "idle");
    assert.equal(state.activeChannelId, null);

    await stopPlayback(state, ui);
    assert.equal(state.playerState.phase, "idle");
    assert.equal(state.activeChannelId, null);
  });

  it("stopPlayback reinicia la ronda de incidentes a 0", async () => {
    clearIncidents();
    const ace = makeSource("ffffffff-ffff-4fff-8fff-ffffffffffff", "f");
    const state = createAppState();
    state.catalog = { version: 1, channels: [CHANNEL], sources: [ace], events: [] };
    state.player = {
      play: async () => undefined,
      resume: async () => undefined,
      stop: async () => undefined,
      destroy: async () => undefined,
      currentAce: () => null,
    } as Player;
    const ui = { renderList() {}, renderStage() {} };

    await playSource(state, ui, CHANNEL, ace);
    assert.ok(state.playbackRoundAt > 0);
    assert.equal(getIncidentPlaybackRound(), state.playbackRoundAt);

    await stopPlayback(state, ui);
    assert.equal(state.playbackRoundAt, 0);
    assert.equal(getIncidentPlaybackRound(), 0);
    assert.equal(state.playerState.phase, "idle");
  });

  it("un stop lento no pone a 0 la ronda de un play posterior", async () => {
    clearIncidents();
    setIncidentPlaybackRound(0);
    const ace = makeSource("99999999-9999-4999-8999-999999999999", "a");
    let releaseStop: (() => void) | null = null;
    const stopPromise = new Promise<void>((resolve) => {
      releaseStop = resolve;
    });
    const state = createAppState();
    state.catalog = { version: 1, channels: [CHANNEL], sources: [ace], events: [] };
    state.player = {
      play: async () => undefined,
      resume: async () => undefined,
      stop: async () => {
        await stopPromise;
      },
      destroy: async () => undefined,
      currentAce: () => null,
    } as Player;
    const ui = { renderList() {}, renderStage() {} };

    await playSource(state, ui, CHANNEL, ace);
    const firstRound = getIncidentPlaybackRound();
    assert.ok(firstRound > 0);

    const stopTask = stopPlayback(state, ui);
    await playSource(state, ui, CHANNEL, ace);
    const nextRound = getIncidentPlaybackRound();
    assert.ok(nextRound > firstRound);

    releaseStop?.();
    await stopTask;

    assert.equal(state.activeChannelId, CHANNEL.id);
    assert.equal(getIncidentPlaybackRound(), nextRound);
    assert.equal(state.playbackRoundAt, nextRound);
  });
});

describe("HLS directo manual", () => {
  it("detiene el reproductor y no reporta salud si llega playing tardío del intento anterior", async () => {
    clearIncidents();
    const reports: { sourceId: string; ok: boolean }[] = [];
    const ace = makeSource("44444444-4444-4444-8444-444444444444", "a");
    const hls = directHlsSource("55555555-5555-4555-8555-555555555555");
    const state = createAppState();
    state.catalog = { version: 1, channels: [CHANNEL], sources: [ace, hls], events: [] };
    let stopCalls = 0;
    state.api = {
      reportSourceHealth: async (sourceId: string, ok: boolean) => {
        reports.push({ sourceId, ok });
      },
    } as unknown as Api;
    state.player = {
      play: async () => undefined,
      resume: async () => undefined,
      stop: async () => {
        stopCalls += 1;
      },
      destroy: async () => undefined,
      currentAce: () => "a".repeat(40),
    } as Player;
    const ui = { renderList() {}, renderStage() {} };

    await playSource(state, ui, CHANNEL, ace);
    handlePlayerState(state, ui, {
      phase: "playing",
      message: "En directo",
      telemetry: null,
      hasPlayedCurrentGeneration: true,
      rebufferStalled: false,
      rebufferAnnounced: false,
    });
    assert.equal(reports.length, 1);

    await playSource(state, ui, CHANNEL, hls, { manual: true });
    assert.equal(stopCalls, 1);
    assert.equal(state.playerState.phase, "error");
    assert.equal(state.playerState.message, DIRECT_HLS_NOT_CONNECTED_MESSAGE);

    handlePlayerState(state, ui, {
      phase: "playing",
      message: "Fantasma",
      telemetry: null,
      hasPlayedCurrentGeneration: true,
      rebufferStalled: false,
      rebufferAnnounced: false,
    });
    assert.equal(reports.length, 1);
    assert.equal(reports[0]?.sourceId, ace.id);
    assert.equal(state.playerState.phase, "error");
  });
});

describe("reporte de salud en playback-controller", () => {
  it("reporta salud positiva solo una vez por intento aunque lleguen múltiples emisiones de playing", async () => {
    const reports: { sourceId: string; ok: boolean }[] = [];
    const state = createAppState();
    const srcA = makeSource("22222222-2222-4222-8222-222222222222", "a");
    const srcB = makeSource("33333333-3333-4333-8333-333333333333", "b");

    state.catalog = { version: 1, channels: [CHANNEL], sources: [srcA, srcB], events: [] };
    state.api = {
      reportSourceHealth: async (sourceId: string, ok: boolean) => {
        reports.push({ sourceId, ok });
      },
    } as unknown as Api;

    state.player = {
      play: async () => undefined,
      resume: async () => undefined,
      stop: async () => undefined,
      destroy: async () => undefined,
      currentAce: () => null,
    } as Player;

    const ui = {
      renderList() {},
      renderStage() {},
    };

    await playSource(state, ui, CHANNEL, srcA);

    handlePlayerState(state, ui, {
      phase: "connecting",
      message: "Buscando",
      telemetry: null,
      hasPlayedCurrentGeneration: false,
      rebufferStalled: false,
      rebufferAnnounced: false,
    });
    assert.equal(reports.length, 0);

    // Simula entrada en playing + varios polls sucesivos de /stat en playing.
    handlePlayerState(state, ui, {
      phase: "playing",
      message: "Señal en marcha.",
      telemetry: { status: "dl", peers: 4, progress: 100, speedDown: 500 },
      hasPlayedCurrentGeneration: true,
      rebufferStalled: false,
      rebufferAnnounced: false,
    });
    handlePlayerState(state, ui, {
      phase: "playing",
      message: "Señal en marcha.",
      telemetry: { status: "dl", peers: 5, progress: 100, speedDown: 600 },
      hasPlayedCurrentGeneration: true,
      rebufferStalled: false,
      rebufferAnnounced: false,
    });
    handlePlayerState(state, ui, {
      phase: "playing",
      message: "Señal en marcha.",
      telemetry: { status: "dl", peers: 6, progress: 100, speedDown: 700 },
      hasPlayedCurrentGeneration: true,
      rebufferStalled: false,
      rebufferAnnounced: false,
    });

    assert.deepEqual(reports, [{ sourceId: srcA.id, ok: true }]);

    // Nuevo intento (failover o cambio de fuente con keepRound: true) reporta una vez para la nueva fuente.
    await playSource(state, ui, CHANNEL, srcB, { manual: false, keepRound: true });
    handlePlayerState(state, ui, {
      phase: "playing",
      message: "Señal en marcha.",
      telemetry: null,
      hasPlayedCurrentGeneration: true,
      rebufferStalled: false,
      rebufferAnnounced: false,
    });
    handlePlayerState(state, ui, {
      phase: "playing",
      message: "Señal en marcha.",
      telemetry: null,
      hasPlayedCurrentGeneration: true,
      rebufferStalled: false,
      rebufferAnnounced: false,
    });
    assert.deepEqual(reports, [
      { sourceId: srcA.id, ok: true },
      { sourceId: srcB.id, ok: true },
    ]);

    // Tras resetPlaybackRound, un nuevo intento sobre srcB vuelve a reportar una vez.
    resetPlaybackRound(state, false);
    handlePlayerState(state, ui, {
      phase: "playing",
      message: "Señal en marcha.",
      telemetry: null,
      hasPlayedCurrentGeneration: true,
      rebufferStalled: false,
      rebufferAnnounced: false,
    });
    assert.equal(reports.length, 3);
  });
});

describe("continuar viendo y failover automático en playback-controller", () => {
  it("solo guarda Continuar viendo al llegar a playing con primer fotograma real, nunca al pulsar", async () => {
    const stored = new Map<string, string>();
    const prevStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: (k: string) => stored.get(k) ?? null,
        setItem: (k: string, v: string) => { stored.set(k, v); },
        removeItem: (k: string) => { stored.delete(k); },
      },
    });
    try {
      const src = makeSource("66666666-6666-4666-8666-666666666666", "a");
      const state = createAppState();
      state.catalog = { version: 1, channels: [CHANNEL], sources: [src], events: [] };
      state.api = { reportSourceHealth: async () => null } as unknown as Api;
      state.player = {
        play: async () => undefined,
        resume: async () => undefined,
        stop: async () => undefined,
        destroy: async () => undefined,
        currentAce: () => null,
      } as Player;
      const ui = { renderList() {}, renderStage() {} };

      // Al pulsar el canal solo entra en connecting: no debe guardarse.
      await playSource(state, ui, CHANNEL, src);
      assert.equal(stored.has(LAST_CHANNEL_KEY), false);

      // Si llega playing SIN primer fotograma (hasPlayedCurrentGeneration=false): tampoco se guarda.
      handlePlayerState(state, ui, {
        phase: "playing",
        message: "Señal en marcha.",
        telemetry: null,
        hasPlayedCurrentGeneration: false,
        rebufferStalled: false,
        rebufferAnnounced: false,
      });
      assert.equal(stored.has(LAST_CHANNEL_KEY), false);

      // Solo cuando llega playing CON primer fotograma real se guarda en localStorage.
      handlePlayerState(state, ui, {
        phase: "playing",
        message: "Señal en marcha.",
        telemetry: null,
        hasPlayedCurrentGeneration: true,
        rebufferStalled: false,
        rebufferAnnounced: false,
      });
      assert.deepEqual(JSON.parse(stored.get(LAST_CHANNEL_KEY) ?? "null"), {
        channelId: CHANNEL.id,
        sourceId: src.id,
      });
    } finally {
      if (prevStorage) Object.defineProperty(globalThis, "localStorage", prevStorage);
    }
  });

  it("cambia automáticamente a la siguiente fuente fiable mostrando Fuente N de M y muestra error claro si fallan todas", async () => {
    const src1 = makeSource("77777771-7777-4777-8777-777777777771", "a");
    const src2 = makeSource("77777772-7777-4777-8777-777777777772", "b");
    const src3 = makeSource("77777773-7777-4777-8777-777777777773", "c");
    src2.priority = 1;
    src3.priority = 2;

    const playedAces: string[] = [];
    const state = createAppState();
    state.catalog = { version: 1, channels: [CHANNEL], sources: [src1, src2, src3], events: [] };
    state.api = { reportSourceHealth: async () => null } as unknown as Api;
    state.player = {
      play: async (aceId: string) => { playedAces.push(aceId); },
      resume: async () => undefined,
      stop: async () => undefined,
      destroy: async () => undefined,
      currentAce: () => null,
    } as Player;
    const ui = { renderList() {}, renderStage() {} };

    await playSource(state, ui, CHANNEL, src1, { manual: false });
    assert.equal(formatSourceProgressLabel(state), "Fuente 1 de 3");
    assert.match(state.playerState.message, /Fuente 1 de 3/);

    await handlePlaybackFailure(state, ui, { kind: "stream", message: "Timeout", telemetry: null });
    assert.equal(state.activeSourceId, src2.id);
    assert.equal(formatSourceProgressLabel(state), "Fuente 2 de 3");
    assert.match(state.playerState.message, /Fuente 2 de 3/);

    await handlePlaybackFailure(state, ui, { kind: "stream", message: "503", telemetry: null });
    assert.equal(state.activeSourceId, src3.id);
    assert.equal(formatSourceProgressLabel(state), "Fuente 3 de 3");

    await handlePlaybackFailure(state, ui, { kind: "stream", message: "503", telemetry: null });
    assert.equal(state.playerState.phase, "error");
    assert.equal(state.playerState.message, "Ninguna fuente de este canal ha respondido.");
    assert.deepEqual(playedAces, [src1.acestreamId, src2.acestreamId, src3.acestreamId]);
  });

  it("un timeout de arranque dispara failover pero NO reporta reportSourceHealth(false), a diferencia de un error del motor", async () => {
    const src1 = makeSource("88888881-8888-4888-8888-888888888881", "a");
    const src2 = makeSource("88888882-8888-4888-8888-888888888882", "b");
    const src3 = makeSource("88888883-8888-4888-8888-888888888883", "c");
    src2.priority = 1;
    src3.priority = 2;

    const healthReports: Array<{ sourceId: string; ok: boolean }> = [];
    const playedAces: string[] = [];
    const state = createAppState();
    state.catalog = { version: 1, channels: [CHANNEL], sources: [src1, src2, src3], events: [] };
    state.api = {
      reportSourceHealth: async (sourceId: string, ok: boolean) => {
        healthReports.push({ sourceId, ok });
        return null;
      },
    } as unknown as Api;
    state.player = {
      play: async (aceId: string) => { playedAces.push(aceId); },
      resume: async () => undefined,
      stop: async () => undefined,
      destroy: async () => undefined,
      currentAce: () => null,
    } as Player;
    const ui = { renderList() {}, renderStage() {} };

    await playSource(state, ui, CHANNEL, src1, { manual: false });
    // Timeout de arranque en src1: salta a src2 SIN penalizar la salud de src1.
    await handlePlaybackFailure(state, ui, {
      kind: "timeout",
      message: "La fuente no ha respondido a tiempo.",
      telemetry: null,
    });
    assert.equal(state.activeSourceId, src2.id);
    assert.deepEqual(healthReports, []);

    // Error real del motor en src2: salta a src3 Y reporta salud negativa para src2.
    await handlePlaybackFailure(state, ui, {
      kind: "stream",
      status: 502,
      message: "Error del motor.",
      telemetry: null,
    });
    assert.equal(state.activeSourceId, src3.id);
    assert.deepEqual(healthReports, [{ sourceId: src2.id, ok: false }]);
    assert.deepEqual(playedAces, [src1.acestreamId, src2.acestreamId, src3.acestreamId]);
  });

  it("respeta el tope de 3 fuentes automáticas por ronda y ofrece Reintentar y Cambiar fuente", async () => {
    const sources = [
      makeSource("99999991-9999-4999-8999-999999999991", "1"),
      makeSource("99999992-9999-4999-8999-999999999992", "2"),
      makeSource("99999993-9999-4999-8999-999999999993", "3"),
      makeSource("99999994-9999-4999-8999-999999999994", "4"),
      makeSource("99999995-9999-4999-8999-999999999995", "5"),
    ];
    sources.forEach((src, i) => { src.priority = i; });

    const playedAces: string[] = [];
    const state = createAppState();
    state.catalog = { version: 1, channels: [CHANNEL], sources, events: [] };
    state.api = { reportSourceHealth: async () => null } as unknown as Api;
    state.player = {
      play: async (aceId: string) => { playedAces.push(aceId); },
      resume: async () => undefined,
      stop: async () => undefined,
      destroy: async () => undefined,
      currentAce: () => null,
    } as Player;
    const ui = { renderList() {}, renderStage() {} };

    await playSource(state, ui, CHANNEL, sources[0]!, { manual: false });
    await handlePlaybackFailure(state, ui, { kind: "timeout", message: "Timeout 1", telemetry: null });
    await handlePlaybackFailure(state, ui, { kind: "timeout", message: "Timeout 2", telemetry: null });
    await handlePlaybackFailure(state, ui, { kind: "timeout", message: "Timeout 3", telemetry: null });

    assert.equal(MAX_AUTO_FAILOVER_SOURCES, 3);
    assert.equal(playedAces.length, 3);
    assert.equal(state.playerState.phase, "error");
    assert.equal(state.playerState.message, AUTO_FAILOVER_BUDGET_MESSAGE);
    assert.match(state.playerState.message, /Reintentar/);
    assert.match(state.playerState.message, /Cambiar fuente/);
    assert.equal(
      stageDiagnosisMessage(
        { at: Date.now(), playbackRound: 1, cause: "engine_error", source: "api", detail: "503" },
        state.playerState.message,
        "lector",
      ),
      AUTO_FAILOVER_BUDGET_MESSAGE,
    );
  });
});
