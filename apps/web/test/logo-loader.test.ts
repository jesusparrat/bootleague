import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createLogoLoader } from "../src/logo-loader.ts";

describe("createLogoLoader", () => {
  it("crea blob URLs con caché LRU acotada y revoca al expulsar o limpiar", async () => {
    let counter = 0;
    const revoked: string[] = [];
    let fetchCalls = 0;
    const loader = createLogoLoader({
      maxEntries: 2,
      fetchLogo: async () => {
        fetchCalls += 1;
        return new Blob(["png"], { type: "image/png" });
      },
      createObjectURL: () => `blob:test-${++counter}`,
      revokeObjectURL: (url) => {
        revoked.push(url);
      },
    });

    const u1 = await loader.load("https://cdn.example.com/1.png");
    const u2 = await loader.load("https://cdn.example.com/2.png");
    const u1Cached = await loader.load("https://cdn.example.com/1.png");
    assert.equal(u1, "blob:test-1");
    assert.equal(u2, "blob:test-2");
    assert.equal(u1Cached, u1);
    assert.equal(fetchCalls, 2);

    // Al tocar u1 antes de cargar u3, la entrada expulsada es u2.
    const u3 = await loader.load("https://cdn.example.com/3.png");
    assert.equal(u3, "blob:test-3");
    assert.deepEqual(revoked, ["blob:test-2"]);
    assert.equal(loader.size(), 2);

    loader.dispose();
    assert.equal(loader.size(), 0);
    assert.deepEqual(revoked.sort(), ["blob:test-1", "blob:test-2", "blob:test-3"]);
  });

  it("deduplica peticiones en vuelo para la misma URL", async () => {
    let fetchCalls = 0;
    let resolveBlob!: (b: Blob) => void;
    const loader = createLogoLoader({
      fetchLogo: () => {
        fetchCalls += 1;
        return new Promise<Blob>((resolve) => {
          resolveBlob = resolve;
        });
      },
      createObjectURL: () => "blob:dedup",
      revokeObjectURL: () => {},
    });

    const p1 = loader.load("https://cdn.example.com/same.png");
    const p2 = loader.load("https://cdn.example.com/same.png");
    resolveBlob(new Blob(["ok"], { type: "image/png" }));
    const [r1, r2] = await Promise.all([p1, p2]);
    assert.equal(r1, "blob:dedup");
    assert.equal(r2, "blob:dedup");
    assert.equal(fetchCalls, 1);
  });

  it("rechaza URLs inválidas, con credenciales o esquemas no http(s)", async () => {
    let fetchCalls = 0;
    const loader = createLogoLoader({
      fetchLogo: async () => {
        fetchCalls += 1;
        return new Blob(["ok"], { type: "image/png" });
      },
      createObjectURL: () => "blob:nope",
      revokeObjectURL: () => {},
    });

    assert.equal(await loader.load(""), null);
    assert.equal(await loader.load("javascript:alert(1)"), null);
    assert.equal(await loader.load("data:image/png;base64,AA=="), null);
    assert.equal(await loader.load("https://user:pass@cdn.example.com/a.png"), null);
    assert.equal(fetchCalls, 0);
  });
});
