import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ApiError } from "../src/api.ts";
import { catalogEnterErrorMessage, shouldClearTokenOnCatalogError } from "../src/catalog-enter.ts";

describe("enter() ante fallo de catálogo", () => {
  it("borra token solo con 401 o 403", () => {
    assert.equal(shouldClearTokenOnCatalogError(new ApiError("x", 401)), true);
    assert.equal(shouldClearTokenOnCatalogError(new ApiError("x", 403)), true);
    assert.equal(shouldClearTokenOnCatalogError(new ApiError("x", 500)), false);
    assert.equal(shouldClearTokenOnCatalogError(new ApiError("x", 0)), false);
    assert.equal(shouldClearTokenOnCatalogError(new TypeError("fetch failed")), false);
  });

  it("mensaje distinto para clave inválida y para fallo temporal", () => {
    assert.equal(catalogEnterErrorMessage(new ApiError("x", 401)), "La clave no vale.");
    assert.equal(catalogEnterErrorMessage(new ApiError("x", 403)), "La clave no vale.");
    assert.equal(catalogEnterErrorMessage(new ApiError("x", 502)), "No se ha podido abrir el catálogo.");
    assert.equal(catalogEnterErrorMessage(new Error("timeout")), "No se ha podido abrir el catálogo.");
  });
});