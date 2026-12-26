import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { formatEngineStatus, formatTelemetry } from "../src/format-telemetry.ts";

describe("formatEngineStatus", () => {
  it("omite idle, vacío y estados desconocidos", () => {
    assert.equal(formatEngineStatus("idle"), null);
    assert.equal(formatEngineStatus(""), null);
    assert.equal(formatEngineStatus("   "), null);
    assert.equal(formatEngineStatus(null), null);
    assert.equal(formatEngineStatus(undefined), null);
    assert.equal(formatEngineStatus("starting_p2p_internal"), null);
    assert.equal(formatEngineStatus("weird_status"), null);
  });

  it("traduce todos los estados conocidos del motor a castellano", () => {
    assert.equal(formatEngineStatus("check"), "Comprobando fuente");
    assert.equal(formatEngineStatus("prebuf"), "Preparando señal");
    assert.equal(formatEngineStatus("prebuf", 42.4), "Preparando señal 42 %");
    assert.equal(formatEngineStatus("prebuf", 0), "Preparando señal");
    assert.equal(formatEngineStatus("dl"), "Recibiendo señal");
    assert.equal(formatEngineStatus("buf"), "Esperando buffer");
    assert.equal(formatEngineStatus("wait"), "Esperando velocidad suficiente");
  });

  it("oculta cualquier detalle interno en variantes de error", () => {
    assert.equal(formatEngineStatus("err"), "Error del motor");
    assert.equal(formatEngineStatus("err;internal stacktrace"), "Error del motor");
    assert.equal(formatEngineStatus("err: socket closed"), "Error del motor");
    assert.equal(formatEngineStatus("err timeout 500"), "Error del motor");
    assert.equal(formatEngineStatus("ERR;BAD_INFOHASH"), "Error del motor");
  });
});

describe("formatTelemetry", () => {
  it("muestra 0 KB/s de forma explícita", () => {
    const text = formatTelemetry({ status: "dl", peers: 0, progress: null, speedDown: 0 });
    assert.ok(text.includes("0 KB/s"));
    assert.ok(text.includes("Recibiendo señal"));
  });

  it("no inventa velocidad si el motor no la da", () => {
    const text = formatTelemetry({ status: "dl", peers: 3, progress: null, speedDown: null });
    assert.ok(!text.includes("KB/s"));
  });

  it("muestra la velocidad redondeada", () => {
    assert.ok(formatTelemetry({ status: "dl", peers: 2, progress: null, speedDown: 120.4 }).includes("120 KB/s"));
  });

  it("no filtra estados crudos ni errores internos del motor", () => {
    const unknownText = formatTelemetry({ status: "internal_debug_state", peers: 4, progress: null, speedDown: 50 });
    assert.equal(unknownText, "4 pares · 50 KB/s");

    const errText = formatTelemetry({ status: "err;secret_engine_code", peers: 0, progress: null, speedDown: 0 });
    assert.equal(errText, "Error del motor · 0 pares · 0 KB/s");
    assert.ok(!errText.includes("secret_engine_code"));
  });
});
