import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ApiError } from "../src/api.ts";
import {
  catalogEnterErrorMessage,
  isRecoverableCatalogError,
  shouldClearTokenOnCatalogError,
} from "../src/catalog-enter.ts";

describe("enter() ante fallo de catálogo", () => {
  it("borra token solo con 401 o 403", () => {
    assert.equal(shouldClearTokenOnCatalogError(new ApiError("x", 401)), true);
    assert.equal(shouldClearTokenOnCatalogError(new ApiError("x", 403)), true);
    assert.equal(shouldClearTokenOnCatalogError(new ApiError("x", 500)), false);
    assert.equal(shouldClearTokenOnCatalogError(new ApiError("x", 0, "network")), false);
    assert.equal(shouldClearTokenOnCatalogError(new ApiError("x", 200, "invalid_json")), false);
    assert.equal(shouldClearTokenOnCatalogError(new TypeError("fetch failed")), false);
  });

  it("considera recuperables los fallos de red, timeout, 5xx y respuesta no JSON", () => {
    assert.equal(isRecoverableCatalogError(new ApiError("x", 0, "network")), true);
    assert.equal(isRecoverableCatalogError(new ApiError("x", 0, "timeout")), true);
    assert.equal(isRecoverableCatalogError(new ApiError("x", 502)), true);
    assert.equal(isRecoverableCatalogError(new ApiError("x", 408)), true);
    assert.equal(isRecoverableCatalogError(new ApiError("x", 429)), true);
    assert.equal(isRecoverableCatalogError(new ApiError("x", 200, "invalid_json")), true);
    assert.equal(isRecoverableCatalogError(new TypeError("Load failed")), true);
    assert.equal(isRecoverableCatalogError(new ApiError("x", 401)), false);
    assert.equal(isRecoverableCatalogError(new ApiError("x", 400)), false);
  });

  it("diferencia clave inválida, timeout, fallo de red, respuesta inesperada y 5xx sin jerga de Tailscale ni iCloud", () => {
    assert.equal(catalogEnterErrorMessage(new ApiError("x", 401)), "La clave no vale.");
    assert.equal(catalogEnterErrorMessage(new ApiError("x", 403)), "La clave no vale.");
    const timeoutMsg = catalogEnterErrorMessage(new ApiError("x", 0, "timeout"));
    const networkMsg = catalogEnterErrorMessage(new ApiError("x", 0, "network"));
    const typeErrorMsg = catalogEnterErrorMessage(new TypeError("Load failed"));
    assert.match(timeoutMsg, /tarda demasiado.*conexión.*reintenta/i);
    assert.match(networkMsg, /Sin conexión.*Comprueba tu conexión.*reintenta/i);
    assert.match(typeErrorMsg, /Sin conexión.*Comprueba tu conexión.*reintenta/i);
    for (const msg of [timeoutMsg, networkMsg, typeErrorMsg]) {
      assert.doesNotMatch(msg, /tailscale|icloud|retransmisión privada/i);
    }
    assert.match(
      catalogEnterErrorMessage(new ApiError("x", 200, "invalid_json")),
      /recargar sin caché/i,
    );
    assert.equal(
      catalogEnterErrorMessage(new ApiError("x", 502)),
      "El servidor no ha podido entregar el catálogo (HTTP 502). Reintenta en unos segundos.",
    );
    assert.equal(
      catalogEnterErrorMessage(new Error("raro")),
      "No se ha podido abrir el catálogo.",
    );
  });
});