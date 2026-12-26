import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Channel, Source } from "@bootleague/domain";
import type { Api } from "../src/api.ts";
import { createAppState } from "../src/app-state.ts";
import {
  clearIncidents,
  getIncidents,
  recordIncident,
  setIncidentPlaybackRound,
} from "../src/diagnostics.ts";
import { DIRECT_HLS_NOT_CONNECTED_MESSAGE } from "../src/playable-source.ts";
import {
  handlePlaybackFailure,
  handlePlayerState,
  playSource,
  resetPlaybackRound,
} from "../src/playback-controller.ts";
import type { Player } from "../src/player.ts";

const CHANNEL_A: Channel = {
  id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  name: "Canal A",
  aliases: [],
  group: "Test",
  broadcaster: null,
  sports: [],
};

const CHANNEL_B: Channel = {
  id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  name: "Canal B",
  aliases: [],
  group: "Test",
  broadcaster: null,
  sports: [],
};

function ace(channelId: string, id: string): Source {
  return {
    id,
    channelId,
    acestreamId: "a".repeat(40),
    quality: "HD",
    label: null,
    priority: 0,
    health: { checks: 0, ok: 0, lastOkAt: null },
  };
}

function directHls(channelId: string, id: string): Source {
  return {
    id,
    channelId,
    acestreamId: "",
    kind: "hls",
    hlsUrl: "https://example.test/x.m3u8",
    quality: null,
    label: null,
    priority: 0,
    health: { checks: 0, ok: 0, lastOkAt: null },
  };
}

function stubState(channel: Channel, sources: Source[]) {
  const state = createAppState();
  state.catalog = { version: 1, channels: [channel], sources, events: [] };
  return state;
}

describe("historial de diagnóstico en reproducción", () => {
  it("no borra incidentes al cambiar de canal, elegir HLS, agotar fuentes ni parar", async () => {
    clearIncidents();
    setIncidentPlaybackRound(1);
    recordIncident({ source: "api", status: 502, detail: "fallo previo", now: 1 });
    assert.equal(getIncidents().length, 1);

    const srcAceA = ace(CHANNEL_A.id, "a1");
    const hlsA = directHls(CHANNEL_A.id, "h1");
    const srcAceB = ace(CHANNEL_B.id, "b1");
    const state = createAppState();
    state.catalog = {
      version: 1,
      channels: [CHANNEL_A, CHANNEL_B],
      sources: [srcAceA, hlsA, srcAceB],
      events: [],
    };
    state.api = {
      reportSourceHealth: async () => ({}),
    } as unknown as Api;
    state.player = {
      play: async () => undefined,
      resume: async () => undefined,
      stop: async () => undefined,
      destroy: async () => undefined,
      currentAce: () => null,
    } as Player;
    const ui = { renderList() {}, renderStage() {} };

    await playSource(state, ui, CHANNEL_B, srcAceB, { manual: false });
    await playSource(state, ui, CHANNEL_A, hlsA, { manual: true });
    assert.equal(state.playerState.message, DIRECT_HLS_NOT_CONNECTED_MESSAGE);

    state.manualSourcePick = false;
    state.activeChannelId = CHANNEL_A.id;
    state.activeSourceId = srcAceA.id;
    state.catalog = {
      ...state.catalog,
      sources: [srcAceA],
    };
    state.attemptedSourceIds = new Set([srcAceA.id]);
    state.failedSourceIds = new Set([srcAceA.id]);
    state.failoverInFlight = false;
    await handlePlaybackFailure(state, ui);
    assert.equal(state.playerState.message, "Ninguna fuente de este canal ha respondido.");

    resetPlaybackRound(state, false);
    state.playbackRoundAt = 0;
    state.playbackAttemptId += 1;
    state.activeChannelId = null;
    state.activeSourceId = null;

    assert.equal(getIncidents().length, 1);
    assert.equal(getIncidents()[0]?.status, 502);
  });
});

describe("carrera HLS directo y stop() lento", () => {
  it("mantiene AceStream en playing si otro intento arranca antes de que stop() termine", async () => {
    clearIncidents();
    const srcAce = ace(CHANNEL_A.id, "ace-race");
    const hls = directHls(CHANNEL_A.id, "hls-race");
    const state = stubState(CHANNEL_A, [srcAce, hls]);
    let stopDone: () => void = () => undefined;
    const stopGate = new Promise<void>((resolve) => {
      stopDone = resolve;
    });
    state.api = { reportSourceHealth: async () => ({}) } as unknown as Api;
    state.player = {
      play: async () => {
        handlePlayerState(state, ui, {
          phase: "playing",
          message: "Señal en marcha.",
          telemetry: null,
          hasPlayedCurrentGeneration: true,
          rebufferStalled: false,
          rebufferAnnounced: false,
        });
      },
      resume: async () => undefined,
      stop: async () => {
        await stopGate;
      },
      destroy: async () => undefined,
      currentAce: () => "a".repeat(40),
    } as Player;
    const ui = { renderList() {}, renderStage() {} };

    const hlsAttempt = playSource(state, ui, CHANNEL_A, hls, { manual: true });
    await playSource(state, ui, CHANNEL_A, srcAce, { manual: true });
    stopDone();
    await hlsAttempt;

    assert.equal(state.playerState.phase, "playing");
    assert.notEqual(state.playerState.message, DIRECT_HLS_NOT_CONNECTED_MESSAGE);
    assert.equal(state.activeSourceId, srcAce.id);
  });
});