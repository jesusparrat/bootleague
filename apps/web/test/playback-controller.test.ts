import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Channel, Source } from "@bootlyga/domain";
import type { Api } from "../src/api.ts";
import { createAppState } from "../src/app-state.ts";
import { handlePlayerState, playSource, resetPlaybackRound } from "../src/playback-controller.ts";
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

describe("reporte de salud en playback-controller", () => {
  it("reporta salud positiva solo una vez por intento aunque lleguen múltiples emisiones de playing", async () => {
    const reports: { sourceId: string; ok: boolean }[] = [];
    const state = createAppState();
    const srcA = makeSource("22222222-2222-4222-8222-222222222222", "a");
    const srcB = makeSource("33333333-3333-4333-8333-333333333333", "b");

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

    handlePlayerState(state, ui, { phase: "connecting", message: "Buscando", telemetry: null });
    assert.equal(reports.length, 0);

    // Simula entrada en playing + varios polls sucesivos de /stat en playing.
    handlePlayerState(state, ui, {
      phase: "playing",
      message: "Señal en marcha.",
      telemetry: { status: "dl", peers: 4, progress: 100, speedDown: 500 },
    });
    handlePlayerState(state, ui, {
      phase: "playing",
      message: "Señal en marcha.",
      telemetry: { status: "dl", peers: 5, progress: 100, speedDown: 600 },
    });
    handlePlayerState(state, ui, {
      phase: "playing",
      message: "Señal en marcha.",
      telemetry: { status: "dl", peers: 6, progress: 100, speedDown: 700 },
    });

    assert.deepEqual(reports, [{ sourceId: srcA.id, ok: true }]);

    // Nuevo intento (failover o cambio de fuente con keepRound: true) reporta una vez para la nueva fuente.
    await playSource(state, ui, CHANNEL, srcB, { manual: false, keepRound: true });
    handlePlayerState(state, ui, { phase: "playing", message: "Señal en marcha.", telemetry: null });
    handlePlayerState(state, ui, { phase: "playing", message: "Señal en marcha.", telemetry: null });
    assert.deepEqual(reports, [
      { sourceId: srcA.id, ok: true },
      { sourceId: srcB.id, ok: true },
    ]);

    // Tras resetPlaybackRound, un nuevo intento sobre srcB vuelve a reportar una vez.
    resetPlaybackRound(state, false);
    handlePlayerState(state, ui, { phase: "playing", message: "Señal en marcha.", telemetry: null });
    assert.equal(reports.length, 3);
  });
});
