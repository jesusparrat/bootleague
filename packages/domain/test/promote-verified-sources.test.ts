import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  promoteVerifiedSources,
  reorderSources,
  type Catalog,
  type Source,
} from "../src/index.ts";

function makeSource(id: string, channelId: string, priority: number, label: string): Source {
  return {
    id,
    channelId,
    acestreamId: label.repeat(40).slice(0, 40).replace(/[^0-9a-f]/gi, "a"),
    kind: "acestream",
    quality: "FHD",
    label,
    priority,
    health: { checks: 2, ok: 1, lastOkAt: "2026-12-27T12:00:00.000Z" },
  };
}

function makeCatalog(): Catalog {
  return {
    version: 1,
    channels: [
      {
        id: "ch-1",
        name: "Canal Mixto",
        aliases: [],
        group: "Deportes",
        broadcaster: null,
        sports: ["football"],
      },
      {
        id: "ch-2",
        name: "Otro Canal",
        aliases: [],
        group: "Deportes",
        broadcaster: null,
        sports: ["football"],
      },
    ],
    sources: [
      makeSource("src-A", "ch-1", 0, "A"),
      makeSource("src-X", "ch-2", 0, "X"),
      makeSource("src-B", "ch-1", 1, "B"),
      makeSource("src-C", "ch-1", 2, "C"),
      makeSource("src-D", "ch-1", 3, "D"),
      makeSource("src-E", "ch-1", 4, "E"),
      makeSource("src-F", "ch-1", 5, "F"),
      makeSource("src-Y", "ch-2", 1, "Y"),
    ],
    events: [],
  };
}

describe("promoteVerifiedSources", () => {
  it("coloca B, D, F delante de A, C, E conservando orden relativo, metadatos y otros canales", () => {
    const initial = makeCatalog();
    const passed = new Map<string, ReadonlySet<string>>([
      ["ch-1", new Set(["src-B", "src-D", "src-F"])],
    ]);

    const res = promoteVerifiedSources(initial, passed);
    assert.equal(res.changed, true);

    const ch1 = res.catalog.sources.filter((s) => s.channelId === "ch-1");
    assert.deepEqual(ch1.map((s) => s.id), ["src-B", "src-D", "src-F", "src-A", "src-C", "src-E"]);
    assert.deepEqual(ch1.map((s) => s.priority), [0, 1, 2, 3, 4, 5]);
    assert.deepEqual(ch1.map((s) => s.label), ["B", "D", "F", "A", "C", "E"]);

    // No modifica ni mueve las fuentes del canal no comprobado
    const ch2 = res.catalog.sources.filter((s) => s.channelId === "ch-2");
    assert.deepEqual(ch2.map((s) => s.id), ["src-X", "src-Y"]);
    assert.equal(res.catalog.sources.length, initial.sources.length);

    // Segunda ejecución sobre el catálogo ya reordenado es estable y no marca cambio
    const second = promoteVerifiedSources(res.catalog, passed);
    assert.equal(second.changed, false);
    assert.equal(second.catalog, res.catalog);
  });

  it("no marca cambio cuando fallan todas o pasan todas las fuentes", () => {
    const initial = makeCatalog();

    const nonePassed = promoteVerifiedSources(
      initial,
      new Map([["ch-1", new Set<string>()]]),
    );
    assert.equal(nonePassed.changed, false);
    assert.equal(nonePassed.catalog, initial);

    const allPassed = promoteVerifiedSources(
      initial,
      new Map([["ch-1", new Set(["src-A", "src-B", "src-C", "src-D", "src-E", "src-F"])]]),
    );
    assert.equal(allPassed.changed, false);
    assert.equal(allPassed.catalog, initial);
  });

  it("respeta el orden lógico previo tras un reorderSources manual", () => {
    const initial = makeCatalog();
    const manuallyOrdered = reorderSources(initial, "ch-1", [
      "src-F",
      "src-E",
      "src-D",
      "src-C",
      "src-B",
      "src-A",
    ]);

    const res = promoteVerifiedSources(
      manuallyOrdered,
      new Map([["ch-1", new Set(["src-B", "src-D", "src-F"])]]),
    );
    assert.equal(res.changed, true);
    const ch1 = res.catalog.sources.filter((s) => s.channelId === "ch-1");
    assert.deepEqual(ch1.map((s) => s.id), ["src-F", "src-D", "src-B", "src-E", "src-C", "src-A"]);
  });
});
