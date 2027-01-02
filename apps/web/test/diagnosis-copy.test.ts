import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isExplicitStageError, stageDiagnosisMessage } from "../src/diagnosis-copy.ts";
import type { Incident } from "../src/diagnostics.ts";
import { clearIncidents, recordIncident, sanitizeDetail } from "../src/diagnostics.ts";
import { DIRECT_HLS_NOT_CONNECTED_MESSAGE } from "../src/playable-source.ts";

function incident(cause: Incident["cause"], detail = ""): Incident {
  return {
    at: 0,
    cause,
    source: "stat",
    detail,
  };
}

describe("diagnosis-copy", () => {
  it("mapea cada causa a una frase accionable", () => {
    assert.match(stageDiagnosisMessage(incident("no_peers"), ""), /otra fuente/);
    assert.match(stageDiagnosisMessage(incident("engine_error"), ""), /motor/);
    assert.match(stageDiagnosisMessage(incident("gateway_session_or_auth"), ""), /clave/);
    assert.match(stageDiagnosisMessage(incident("player_error"), ""), /reproductor/);
  });

  it("usa el mensaje de reserva si no hay incidente", () => {
    assert.equal(stageDiagnosisMessage(null, "Fallo puntual."), "Fallo puntual.");
  });

  it("no pisa el aviso de HLS directo aunque haya un incidente global previo", () => {
    clearIncidents();
    const prev = recordIncident({
      source: "api",
      status: 502,
      detail: "fallo motor",
      now: Date.now(),
    });
    const line = stageDiagnosisMessage(prev, DIRECT_HLS_NOT_CONNECTED_MESSAGE);
    assert.equal(line, DIRECT_HLS_NOT_CONNECTED_MESSAGE);
    assert.ok(isExplicitStageError(DIRECT_HLS_NOT_CONNECTED_MESSAGE));
  });

  it("reutiliza sanitizeDetail en el detalle", () => {
    const raw = "Bearer secreto123 y https://user:pass@host.example.test/path";
    const cleaned = sanitizeDetail(raw);
    const line = stageDiagnosisMessage(incident("unknown", cleaned), "");
    assert.match(line, /\(.*\)/);
    assert.doesNotMatch(line, /secreto123/);
  });

  it("usa copy llano para lectores sin jerga de contenedor, clave ni Tailscale", () => {
    for (const cause of ["no_peers", "engine_error", "gateway_session_or_auth", "player_error", "unknown"] as const) {
      const msg = stageDiagnosisMessage(incident(cause, "detalle tecnico"), "", "lector");
      assert.doesNotMatch(msg, /contenedor|clave|tailscale|icloud|detalle tecnico/i);
    }
  });
});