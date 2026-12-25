import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import {
  classifyIncident,
  clearIncidents,
  createPeersTracker,
  formatIncidentLabel,
  getIncidents,
  getLastIncidentSince,
  MAX_INCIDENTS,
  readUpstreamReason,
  recordIncident,
  sanitizeDetail,
  setIncidentPlaybackRound,
  subscribeIncidents,
} from "../src/diagnostics.ts";

const zero = { status: "prebuf", peers: 0, progress: 0, speedDown: 0 };

describe("diagnostics", () => {
  beforeEach(() => clearIncidents());

  it("no_peers solo tras 3 lecturas seguidas con 0 pares", () => {
    const tracker = createPeersTracker();
    assert.equal(tracker.observe(zero, 0), false);
    assert.equal(tracker.observe(zero, 2_000), false);
    assert.equal(tracker.observe(zero, 4_000), true);
    assert.equal(tracker.observe(zero, 6_000), false);
  });

  it("un 0 aislado no es no_peers", () => {
    const tracker = createPeersTracker();
    assert.equal(tracker.observe(zero, 0), false);
    assert.equal(tracker.observe({ ...zero, peers: 2 }, 2_000), false);
    assert.equal(tracker.observe(zero, 4_000), false);
    assert.equal(tracker.observe(zero, 6_000), false);
  });

  it("lecturas fuera de la ventana de 15 s no cuentan", () => {
    const tracker = createPeersTracker();
    assert.equal(tracker.observe(zero, 0), false);
    assert.equal(tracker.observe(zero, 10_000), false);
    assert.equal(tracker.observe(zero, 20_000), false);
  });

  it("descarga útil o estado distinto reinician la cuenta", () => {
    const tracker = createPeersTracker();
    tracker.observe(zero, 0);
    tracker.observe(zero, 2_000);
    assert.equal(tracker.observe({ ...zero, speedDown: 40 }, 4_000), false);
    assert.equal(tracker.observe(zero, 6_000), false);
    assert.equal(tracker.observe({ status: "idle", peers: 0, progress: null, speedDown: 0 }, 8_000), false);
  });

  it("clasifica las cinco causas", () => {
    assert.equal(recordIncident({ source: "stat", cause: "no_peers" }).cause, "no_peers");
    assert.equal(classifyIncident({ source: "stat", statError: "timeout" }), "engine_error");
    assert.equal(classifyIncident({ source: "hls", upstreamReason: "engine_timeout", status: 503 }), "engine_error");
    assert.equal(classifyIncident({ source: "api", status: 503, code: "p2p_capacity" }), "gateway_session_or_auth");
    assert.equal(classifyIncident({ source: "api", status: 429, code: "viewers_capacity" }), "gateway_session_or_auth");
    assert.equal(classifyIncident({ source: "api", status: 401 }), "gateway_session_or_auth");
    assert.equal(classifyIncident({ source: "hls", hlsType: "mediaError" }), "player_error");
    assert.equal(classifyIncident({ source: "native" }), "player_error");
    assert.equal(classifyIncident({ source: "manifest" }), "unknown");
  });

  it("p2p_capacity con 503 no se confunde con fallo del motor", () => {
    assert.equal(
      classifyIncident({ source: "api", status: 503, code: "p2p_capacity", upstreamReason: "engine_http_error" }),
      "gateway_session_or_auth",
    );
  });

  it("el anillo guarda solo los últimos 20", () => {
    for (let i = 0; i < 25; i += 1) recordIncident({ source: "api", status: 500, detail: `n${i}` });
    const list = getIncidents();
    assert.equal(list.length, MAX_INCIDENTS);
    assert.equal(list[0]?.detail, "n5");
    assert.equal(list[19]?.detail, "n24");
  });

  it("no filtra tokens, aceId ni URLs completas", () => {
    const aceId = "a".repeat(40);
    const incident = recordIncident({
      source: "hls",
      detail: `fallo https://host.local/v1/hls/x/index.m3u8?token=secreto ${aceId} Bearer abc.def token=zzz`,
    });
    assert.ok(!incident.detail.includes("secreto"));
    assert.ok(!incident.detail.includes(aceId));
    assert.ok(!incident.detail.includes("abc.def"));
    assert.ok(!incident.detail.includes("zzz"));
    assert.ok(incident.detail.includes("/v1/hls/x/index.m3u8"));
    assert.equal(sanitizeDetail("").length, 0);
  });

  it("suscripción y limpieza", () => {
    let calls = 0;
    const off = subscribeIncidents(() => {
      calls += 1;
    });
    recordIncident({ source: "api" });
    clearIncidents();
    off();
    recordIncident({ source: "api" });
    assert.equal(calls, 2);
    assert.equal(getIncidents().length, 1);
  });

  it("playbackRound explícito conserva la ronda aunque avance la global", () => {
    setIncidentPlaybackRound(1);
    recordIncident({ source: "api", detail: "ronda 1", playbackRound: 1 });
    setIncidentPlaybackRound(9);
    recordIncident({ source: "api", detail: "ronda 9 tardía", playbackRound: 1, now: 2 });
    assert.equal(getLastIncidentSince(1)?.detail, "ronda 9 tardía");
    assert.equal(getIncidents().filter((i) => i.playbackRound === 1).length, 2);
    assert.equal(getIncidents().at(-1)?.playbackRound, 1);
  });

  it("etiqueta en español y lectura de cabecera", () => {
    const incident = recordIncident({ source: "hls", status: 503, upstreamReason: "manifest_not_ready" });
    assert.equal(formatIncidentLabel(incident), "Fallo del motor (manifest_not_ready)");
    const response = new Response(null, { headers: { "X-BootLeague-Upstream-Reason": "engine_timeout" } });
    assert.equal(readUpstreamReason(response), "engine_timeout");
    assert.equal(readUpstreamReason(undefined), undefined);
  });
});
