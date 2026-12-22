import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { applyPairingCodeToDialog } from "../src/pairing-dialog-flow.ts";

describe("diálogo de emparejamiento tras createPairingCode", () => {
  it("no pinta código ni arranca cuenta atrás si el diálogo ya está cerrado", () => {
    let code = "";
    let copyEnabled = false;
    let countdownStarted = false;
    applyPairingCodeToDialog(
      false,
      { code: "123456", expiresAt: "2030-01-01T00:05:00.000Z" },
      {
        setCode(c) {
          code = c;
        },
        enableCopy() {
          copyEnabled = true;
        },
        startCountdown() {
          countdownStarted = true;
        },
      },
    );
    assert.equal(code, "");
    assert.equal(copyEnabled, false);
    assert.equal(countdownStarted, false);
  });

  it("actualiza UI y arranca cuenta atrás si el diálogo sigue abierto", () => {
    let code = "";
    let copyEnabled = false;
    let expiresAt = "";
    applyPairingCodeToDialog(
      true,
      { code: "654321", expiresAt: "2030-01-01T00:10:00.000Z" },
      {
        setCode(c) {
          code = c;
        },
        enableCopy() {
          copyEnabled = true;
        },
        startCountdown(iso) {
          expiresAt = iso;
        },
      },
    );
    assert.equal(code, "654321");
    assert.equal(copyEnabled, true);
    assert.equal(expiresAt, "2030-01-01T00:10:00.000Z");
  });
});