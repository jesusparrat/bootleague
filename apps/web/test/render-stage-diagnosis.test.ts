import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createAppState } from "../src/app-state.ts";
import { isExplicitStageError, stageDiagnosisMessage } from "../src/diagnosis-copy.ts";
import {
  clearIncidents,
  getLastIncidentSince,
  recordIncident,
  setIncidentPlaybackRound,
} from "../src/diagnostics.ts";
import { DIRECT_HLS_NOT_CONNECTED_MESSAGE } from "../src/playable-source.ts";

describe("diagnóstico del escenario por ronda", () => {
  it("ignora incidentes anteriores a playbackRoundAt", () => {
    clearIncidents();
    setIncidentPlaybackRound(1);
    recordIncident({ source: "api", status: 502, detail: "viejo", now: 1000 });
    const state = createAppState();
    state.playbackRoundAt = 2;
    assert.equal(getLastIncidentSince(state.playbackRoundAt), null);

    setIncidentPlaybackRound(2);
    recordIncident({ source: "api", status: 503, detail: "nuevo", now: 6000 });
    const incident = getLastIncidentSince(state.playbackRoundAt);
    assert.ok(incident);
    const line = stageDiagnosisMessage(incident, "El motor no ha entregado vídeo.");
    assert.match(line, /motor no responde|gateway|reproductor|pares|vídeo estable/i);
  });

  it("conserva el mensaje explícito de HLS tras incidente en la misma ronda", () => {
    clearIncidents();
    recordIncident({ source: "api", status: 502, detail: "misma ronda", now: Date.now() });
    const msg = stageDiagnosisMessage(
      recordIncident({ source: "api", status: 502, now: Date.now() }),
      DIRECT_HLS_NOT_CONNECTED_MESSAGE,
    );
    assert.equal(msg, DIRECT_HLS_NOT_CONNECTED_MESSAGE);
    assert.ok(isExplicitStageError(DIRECT_HLS_NOT_CONNECTED_MESSAGE));
  });
});