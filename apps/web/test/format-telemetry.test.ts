import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { formatTelemetry } from "../src/format-telemetry.ts";

describe("formatTelemetry", () => {
  it("muestra 0 KB/s de forma explícita", () => {
    const text = formatTelemetry({ status: "dl", peers: 0, progress: null, speedDown: 0 });
    assert.ok(text.includes("0 KB/s"));
  });

  it("no inventa velocidad si el motor no la da", () => {
    const text = formatTelemetry({ status: "dl", peers: 3, progress: null, speedDown: null });
    assert.ok(!text.includes("KB/s"));
  });

  it("muestra la velocidad redondeada", () => {
    assert.ok(formatTelemetry({ status: "dl", peers: 2, progress: null, speedDown: 120.4 }).includes("120 KB/s"));
  });
});
