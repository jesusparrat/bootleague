import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { copyTextSafe, MANUAL_COPY_HINT } from "../src/clipboard-copy.ts";

describe("copia segura al portapapeles", () => {
  it("devuelve manual si no hay API de portapapeles", async () => {
    assert.equal(await copyTextSafe("123456", undefined), "manual");
    assert.equal(await copyTextSafe("123456", {}), "manual");
    assert.equal(await copyTextSafe("123456", { writeText: undefined }), "manual");
    assert.equal(MANUAL_COPY_HINT.includes("Anótalo"), true);
  });

  it("devuelve manual si writeText rechaza la promesa", async () => {
    const clipboard = {
      writeText: async () => {
        throw new Error("denied");
      },
    };
    assert.equal(await copyTextSafe("123456", clipboard), "manual");
  });

  it("devuelve copied si writeText resuelve", async () => {
    let written = "";
    const clipboard = {
      writeText: async (text: string) => {
        written = text;
      },
    };
    assert.equal(await copyTextSafe("654321", clipboard), "copied");
    assert.equal(written, "654321");
  });
});