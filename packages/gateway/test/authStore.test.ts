import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { sanitizeDeviceName } from "../src/authStore.ts";

describe("sanitizeDeviceName", () => {
  it("elimina controles ASCII y usa Dispositivo si el resultado queda vacío", () => {
    assert.equal(sanitizeDeviceName("Sal\u0001ón"), "Salón");
    assert.equal(sanitizeDeviceName("\u0000\u001f\u007f"), "Dispositivo");
    assert.equal(sanitizeDeviceName("  \n\t  "), "Dispositivo");
  });
});
