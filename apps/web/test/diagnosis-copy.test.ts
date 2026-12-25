import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { stageDiagnosisMessage } from "../src/diagnosis-copy.ts";
import type { Incident } from "../src/diagnostics.ts";
import { sanitizeDetail } from "../src/diagnostics.ts";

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

  it("reutiliza sanitizeDetail en el detalle", () => {
    const raw = "Bearer secreto123 y https://user:pass@host.example.test/path";
    const cleaned = sanitizeDetail(raw);
    const line = stageDiagnosisMessage(incident("unknown", cleaned), "");
    assert.match(line, /\(.*\)/);
    assert.doesNotMatch(line, /secreto123/);
  });
});