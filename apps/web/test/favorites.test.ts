import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { Window as HappyWindow } from "happy-dom";
import type { Channel, Source } from "@bootleague/domain";
import {
  FAVORITES_STORAGE_KEY,
  readFavoriteChannelIds,
  saveFavoriteChannelIds,
  toggleFavoriteChannelId,
} from "../src/favorites.ts";

const testDir = dirname(fileURLToPath(import.meta.url));
const html = readFileSync(join(testDir, "../index.html"), "utf8");

function memoryStorage(initial: Record<string, string> = {}) {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    dump: () => Object.fromEntries(map.entries()),
  };
}

function makeChannel(id: string, name: string, order?: number): Channel {
  const base: Channel = {
    id,
    name,
    aliases: [],
    group: "Deportes",
    broadcaster: null,
    sports: ["football"],
  };
  return order === undefined ? base : { ...base, order };
}

function makeSource(id: string, channelId: string): Source {
  return {
    id,
    channelId,
    acestreamId: `sintetico-${id}`,
    quality: "FHD",
    label: null,
    priority: 0,
    health: { checks: 0, ok: 0, lastOkAt: null },
  };
}

describe("favoritos locales en localStorage", () => {
  it("usa la clave bootleague.channel-favorites.v1 y valida entradas corruptas al leer", () => {
    assert.equal(FAVORITES_STORAGE_KEY, "bootleague.channel-favorites.v1");

    assert.deepEqual([...readFavoriteChannelIds(memoryStorage())], []);
    assert.deepEqual([...readFavoriteChannelIds(memoryStorage({ [FAVORITES_STORAGE_KEY]: "{roto" }))], []);
    assert.deepEqual([...readFavoriteChannelIds(memoryStorage({ [FAVORITES_STORAGE_KEY]: '{"a":1}' }))], []);
    assert.deepEqual(
      [...readFavoriteChannelIds(memoryStorage({ [FAVORITES_STORAGE_KEY]: JSON.stringify([" ch-1 ", "", null, 42, "ch-1", "ch-2"]) }))],
      ["ch-1", "ch-2"],
    );

    const brokenStorage = {
      getItem() {
        throw new Error("denied");
      },
      setItem() {
        throw new Error("quota");
      },
    };
    assert.deepEqual([...readFavoriteChannelIds(brokenStorage)], []);
    assert.deepEqual([...saveFavoriteChannelIds(["ch-1"], brokenStorage)], ["ch-1"]);
  });

  it("alterna favoritos y los guarda localmente", () => {
    const store = memoryStorage();
    const afterAdd = toggleFavoriteChannelId(new Set(), "ch-2", store);
    assert.deepEqual([...afterAdd], ["ch-2"]);
    assert.equal(store.dump()[FAVORITES_STORAGE_KEY], JSON.stringify(["ch-2"]));

    const afterSecond = toggleFavoriteChannelId(afterAdd, "ch-1", store);
    assert.deepEqual([...afterSecond], ["ch-2", "ch-1"]);

    const afterRemove = toggleFavoriteChannelId(afterSecond, "ch-2", store);
    assert.deepEqual([...afterRemove], ["ch-1"]);
    assert.deepEqual([...readFavoriteChannelIds(store)], ["ch-1"]);
  });
});

describe("visibleChannels y botón estrella accesible en renderList", () => {
  let happyWindow: HappyWindow | undefined;
  let savedDocument: Document | undefined;
  let savedWindow: (Window & typeof globalThis) | undefined;
  let savedHTMLButtonElement: typeof HTMLButtonElement | undefined;
  let savedHTMLElement: typeof HTMLElement | undefined;

  let createAppState: typeof import("../src/app-state.ts").createAppState;
  let visibleChannels: typeof import("../src/catalog-view.ts").visibleChannels;
  let renderList: typeof import("../src/render-channels.ts").renderList;
  let dom: typeof import("../src/dom.ts").dom;

  before(async () => {
    happyWindow = new HappyWindow({ url: "http://127.0.0.1/" });
    happyWindow.document.write(html);
    savedDocument = globalThis.document;
    savedWindow = globalThis.window;
    savedHTMLButtonElement = globalThis.HTMLButtonElement;
    savedHTMLElement = globalThis.HTMLElement;
    globalThis.document = happyWindow.document as unknown as Document;
    globalThis.window = happyWindow as unknown as Window & typeof globalThis;
    globalThis.HTMLButtonElement = happyWindow.HTMLButtonElement as unknown as typeof HTMLButtonElement;
    globalThis.HTMLElement = happyWindow.HTMLElement as unknown as typeof HTMLElement;

    ({ createAppState } = await import("../src/app-state.ts"));
    ({ visibleChannels } = await import("../src/catalog-view.ts"));
    ({ renderList } = await import("../src/render-channels.ts"));
    ({ dom } = await import("../src/dom.ts"));
  });

  after(() => {
    if (savedDocument !== undefined) globalThis.document = savedDocument;
    if (savedWindow !== undefined) globalThis.window = savedWindow;
    if (savedHTMLButtonElement !== undefined) globalThis.HTMLButtonElement = savedHTMLButtonElement;
    if (savedHTMLElement !== undefined) globalThis.HTMLElement = savedHTMLElement;
    happyWindow?.happyDOM.close();
  });

  it("respeta el orden por marca/order en categorías normales sin arrastrar favoritos arriba y agrupa favoritos en su chip dedicado", () => {
    const state = createAppState();
    state.catalog = {
      version: 1,
      channels: [
        makeChannel("ch-z", "Zeta"),
        makeChannel("ch-ord2", "Orden 2", 2),
        makeChannel("ch-a", "Alfa"),
        makeChannel("ch-ord1", "Orden 1", 1),
      ],
      sources: [
        makeSource("s-z", "ch-z"),
        makeSource("s-ord2", "ch-ord2"),
        makeSource("s-a", "ch-a"),
        makeSource("s-ord1", "ch-ord1"),
      ],
      events: [],
    };
    state.favoriteChannelIds = new Set(["ch-a", "obsoleto-999"]);

    // Helper legacy visibleChannels sigue manteniendo orden estable de dominio
    assert.deepEqual(
      visibleChannels(state).map((row) => row.channel.id),
      ["ch-a", "ch-ord1", "ch-ord2", "ch-z"],
    );

    // En renderList (Todos), los favoritos mantienen su orden natural (no rompen bloques de marcas)
    const store = memoryStorage();
    const actions = {
      onPlayChannel() {},
      onEditChannel() {},
      onRemoveChannel() {},
      onToggleFavorite(channelId: string) {
        state.favoriteChannelIds = toggleFavoriteChannelId(state.favoriteChannelIds, channelId, store);
        renderList(state, actions);
      },
    };

    renderList(state, actions);
    const renderedIds = [...dom.channels.querySelectorAll<HTMLLIElement>("li.channel")].map((el) => el.dataset.channelId);
    assert.deepEqual(renderedIds, ["ch-ord1", "ch-ord2", "ch-z", "ch-a"]);

    const favButtons = [...dom.channels.querySelectorAll<HTMLButtonElement>(".channel-fav")];
    assert.equal(favButtons.length, 4);
    const alfaBtn = favButtons.find((btn) => btn.dataset.channelId === "ch-a");
    assert.equal(alfaBtn?.getAttribute("aria-pressed"), "true");
    assert.equal(alfaBtn?.getAttribute("aria-label"), "Quitar Alfa de favoritos");

    // Pulsar estrella en Zeta lo añade a favoritos sin alterar el orden natural en Todos
    const zetaBtn = favButtons.find((btn) => btn.dataset.channelId === "ch-z");
    assert.ok(zetaBtn);
    zetaBtn.click();

    const namesAfter = [...dom.channels.querySelectorAll(".channel-name")].map((el) => el.textContent);
    assert.deepEqual(namesAfter, ["Orden 1", "Orden 2", "Zeta", "Alfa"]);

    // Al entrar en el chip Favoritos aparecen exactamente los 2 favoritos
    const favChip = dom.groups.querySelector<HTMLButtonElement>('button[data-category="favorites"]');
    assert.ok(favChip);
    assert.equal(favChip.textContent, "Favoritos 2");
    favChip.click();
    const favNames = [...dom.channels.querySelectorAll(".channel-name")].map((el) => el.textContent);
    assert.deepEqual(favNames, ["Zeta", "Alfa"]);

    // El chip residual "Otros" aparece con >= 3 canales y se oculta si solo hay 1-2 canales sueltos (p. ej. Disney Junior)
    state.catalog.channels = [
      { ...makeChannel("ch-dj", "Disney Junior"), group: "Infantil", sports: [] },
      { ...makeChannel("ch-cl", "Clan"), group: "Infantil", sports: [] },
      { ...makeChannel("ch-bo", "Boing"), group: "Infantil", sports: [] },
    ];
    state.catalog.sources = [
      makeSource("s-dj", "ch-dj"),
      makeSource("s-cl", "ch-cl"),
      makeSource("s-bo", "ch-bo"),
    ];
    state.channelCategory = "all";
    renderList(state, actions);
    assert.ok(dom.groups.querySelector('button[data-category="other"]'));

    state.catalog.channels = [{ ...makeChannel("ch-dj", "Disney Junior"), group: "Infantil", sports: [] }];
    state.catalog.sources = [makeSource("s-dj", "ch-dj")];
    state.channelCategory = "other";
    renderList(state, actions);
    assert.equal(dom.groups.querySelector('button[data-category="other"]'), null);
    assert.equal(state.channelCategory, "all");
  });
});
