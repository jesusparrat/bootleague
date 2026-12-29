import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  formatTvCodeDisplay,
  isCompleteTvCode,
  sanitizeTvCodeInput,
  tvApproveErrorMessage,
} from "../src/device-flow.ts";

describe("device-flow helpers en PWA", () => {
  it("sanitiza caracteres ambiguos (0/O/1/I), pasa a mayúsculas y formatea XXXX-XXXX", () => {
    assert.equal(sanitizeTvCodeInput("k7m9-p4x2"), "K7M9P4X2");
    assert.equal(sanitizeTvCodeInput("0O1I k7m9 p4x2 zzz"), "K7M9P4X2");
    assert.equal(formatTvCodeDisplay("K7M9"), "K7M9");
    assert.equal(formatTvCodeDisplay("K7M9P4X2"), "K7M9-P4X2");
    assert.equal(isCompleteTvCode("k7m9-p4x2"), true);
    assert.equal(isCompleteTvCode("k7m9-0000"), false);
  });

  it("mapea códigos de error HTTP a mensajes claros en castellano", () => {
    assert.match(tvApproveErrorMessage(400, "account_required"), /cuenta familiar activa/i);
    assert.match(tvApproveErrorMessage(403, "account_mismatch"), /tu propia cuenta/i);
    assert.match(tvApproveErrorMessage(400, "invalid_code"), /8 caracteres/i);
    assert.match(tvApproveErrorMessage(401, "device_flow_invalid_or_expired"), /caducado/i);
    assert.match(tvApproveErrorMessage(409, "account_device_quota"), /límite de dispositivos/i);
    assert.match(tvApproveErrorMessage(429, "too_many_attempts"), /Demasiados intentos/i);
  });
});
