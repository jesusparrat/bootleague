import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { formatAdminTimestamp } from "../src/admin-time.ts";

describe("formatAdminTimestamp (YYYY-MM-DD HH:MM:SS en Europe/Madrid)", () => {
  it("formatea hora de invierno (CET, UTC+1) y verano (CEST, UTC+2) de forma determinista", () => {
    assert.equal(formatAdminTimestamp("2026-12-30T14:05:09.000Z"), "2026-12-30 15:05:09");
    assert.equal(formatAdminTimestamp("2026-07-15T21:30:45.000Z"), "2026-07-15 23:30:45");
  });

  it("formatea medianoche en Madrid como 00:xx:xx (nunca 24:xx:xx)", () => {
    assert.equal(formatAdminTimestamp("2026-12-29T23:04:38.000Z"), "2026-12-30 00:04:38");
    assert.equal(formatAdminTimestamp("2026-07-15T22:00:00.000Z"), "2026-07-16 00:00:00");
  });

  it("devuelve la cadena original si la entrada no es una fecha válida", () => {
    assert.equal(formatAdminTimestamp("no-es-fecha"), "no-es-fecha");
  });
});
