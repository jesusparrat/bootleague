import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { sanitizeDeviceName } from "../src/authStore.ts";

describe("sanitizeDeviceName", () => {
  it("elimina controles ASCII y usa Dispositivo si el resultado queda vacío", () => {
    assert.equal(sanitizeDeviceName("Sal\u0001ón"), "Salón");
    assert.equal(sanitizeDeviceName("\u0000\u001f\u007f"), "Dispositivo");
    assert.equal(sanitizeDeviceName("  \n\t  "), "Dispositivo");
  });

  it("convierte saltos de línea y tabuladores en espacios antes de recortar", () => {
    assert.equal(sanitizeDeviceName("a\nb"), "a b");
    assert.equal(sanitizeDeviceName("a\r\nb"), "a b");
    assert.equal(sanitizeDeviceName("Sala\tTV"), "Sala TV");
    assert.equal(sanitizeDeviceName("Televisión de Jesús"), "Televisión de Jesús");
    assert.equal(sanitizeDeviceName("a\u200bb"), "ab");
  });
});
