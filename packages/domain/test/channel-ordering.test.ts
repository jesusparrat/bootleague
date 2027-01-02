import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  compareChannelsForDisplay,
  parseCatalog,
  sortChannelsForDisplay,
  type DisplayChannel,
} from "../src/index.ts";

function ch(id: string, name: string, order?: number): DisplayChannel {
  return order === undefined ? { id, name } : { id, name, order };
}

describe("sortChannelsForDisplay y order opcional", () => {
  it("prioriza favoritos, luego order ascendente y conserva la posición original del catálogo sin order", () => {
    const channels = [
      ch("c-zeta", "Zeta TV"),
      ch("c-order-20", "Canal 20", 20),
      ch("c-alfa", "Alfa TV"),
      ch("c-order-10", "Canal 10", 10),
      ch("c-fav-no-order", "Omega Fav"),
      ch("c-fav-order-2", "Fav Dos", 2),
      ch("c-fav-order-1", "Fav Uno", 1),
    ];

    const sorted = sortChannelsForDisplay(channels, [
      "c-fav-no-order",
      "c-fav-order-2",
      "c-fav-order-1",
    ]);

    assert.deepEqual(
      sorted.map((item) => item.id),
      [
        "c-fav-order-1",
        "c-fav-order-2",
        "c-fav-no-order",
        "c-order-10",
        "c-order-20",
        "c-zeta",
        "c-alfa",
      ],
    );
  });

  it("sin favoritos ni order preserva el orden original del catálogo antes que A-Z ciego", () => {
    const channels = [
      ch("c-1", "Red Norte Liga"),
      ch("c-2", "Circuito Motor F1"),
      ch("c-3", "Canal Uno"),
      ch("c-4", "Canal Tres"),
    ];

    const sorted = sortChannelsForDisplay(channels);
    assert.deepEqual(
      sorted.map((item) => item.id),
      ["c-1", "c-2", "c-3", "c-4"],
    );
  });

  it("ignora identificadores favoritos obsoletos que ya no están en el catálogo", () => {
    const channels = [
      ch("c-b", "Canal B"),
      ch("c-a", "Canal A"),
    ];

    const sorted = sortChannelsForDisplay(channels, ["borrado-1", "c-a", "borrado-2"]);
    assert.deepEqual(sorted.map((item) => item.id), ["c-a", "c-b"]);
  });

  it("desempata order iguales por posición original y usa collator es-ES como desempate final", () => {
    const sameOrder = [
      ch("c-2", "Zebra", 5),
      ch("c-1", "Águila", 5),
    ];
    assert.deepEqual(
      sortChannelsForDisplay(sameOrder).map((item) => item.id),
      ["c-2", "c-1"],
    );

    const emptyFavs = new Set<string>();
    assert.ok(compareChannelsForDisplay(ch("a", "Álava"), ch("b", "Beta"), emptyFavs) < 0);
    assert.ok(compareChannelsForDisplay(ch("n", "Norte"), ch("ny", "Ñandú"), emptyFavs) < 0);
    assert.ok(compareChannelsForDisplay(ch("ny", "Ñandú"), ch("o", "Oeste"), emptyFavs) < 0);
  });

  it("parseCatalog mantiene compatibilidad 100 % con catálogos sin order y valida order entero", () => {
    const raw = {
      version: 1,
      channels: [
        {
          id: "11111111-1111-4111-8111-111111111111",
          name: "Sin Order",
          aliases: [],
          group: "TDT",
          broadcaster: null,
          sports: [],
        },
        {
          id: "22222222-2222-4222-8222-222222222222",
          name: "Con Order",
          aliases: [],
          group: "Deportes",
          broadcaster: null,
          sports: ["football"],
          order: 0,
        },
      ],
      sources: [],
      events: [],
    };
    const parsed = parseCatalog(raw);
    assert.equal(parsed.channels[0]?.order, undefined);
    assert.equal(parsed.channels[1]?.order, 0);

    assert.throws(() => parseCatalog({
      ...raw,
      channels: [{ ...raw.channels[0], order: "1" }],
    }));
    assert.throws(() => parseCatalog({
      ...raw,
      channels: [{ ...raw.channels[0], order: 1.5 }],
    }));
  });
});
