import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { applyPairingCodeToDialog, suggestDeviceName } from "../src/pairing-dialog-flow.ts";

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

describe("suggestDeviceName", () => {
  it("sugiere etiquetas descriptivas según user agent", () => {
    assert.equal(
      suggestDeviceName("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1"),
      "iPhone · Safari",
    );
    assert.equal(
      suggestDeviceName("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36"),
      "Windows · Chrome",
    );
    assert.equal(
      suggestDeviceName("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0"),
      "Windows · Edge",
    );
    assert.equal(
      suggestDeviceName("Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/130.0.0.0 Mobile Safari/537.36"),
      "Android · Chrome",
    );
    assert.equal(suggestDeviceName(""), "Dispositivo");
  });
});