import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { Window as HappyWindow } from "happy-dom";
import { addChannel } from "@bootleague/domain";
import { ApiError } from "../src/api.ts";
import { createAppState } from "../src/app-state.ts";
import { createLogoLoader } from "../src/logo-loader.ts";

let activeWindow: HappyWindow | null = null;
const prevDocument = globalThis.document;
const prevWindow = globalThis.window;
const prevIO = globalThis.IntersectionObserver;
const prevHTMLButtonElement = globalThis.HTMLButtonElement;
const prevHTMLElement = globalThis.HTMLElement;

class MockIntersectionObserver {
  static latest: MockIntersectionObserver | null = null;
  readonly observed = new Set<Element>();
  readonly callback: IntersectionObserverCallback;
  disconnected = false;

  constructor(callback: IntersectionObserverCallback) {
    this.callback = callback;
    MockIntersectionObserver.latest = this;
  }

  observe(el: Element) {
    this.observed.add(el);
  }

  unobserve(el: Element) {
    this.observed.delete(el);
  }

  disconnect() {
    this.disconnected = true;
    this.observed.clear();
  }

  takeRecords(): IntersectionObserverEntry[] {
    return [];
  }

  trigger(entries: Array<{ target: Element; isIntersecting: boolean }>) {
    this.callback(
      entries.map((entry) => ({
        target: entry.target,
        isIntersecting: entry.isIntersecting,
      })) as IntersectionObserverEntry[],
      this as unknown as IntersectionObserver,
    );
  }
}

function ensureMinimalChannelDom() {
  if (activeWindow) {
    document.querySelector("#channels")?.replaceChildren();
    document.querySelector("#groups")?.replaceChildren();
    return;
  }
  activeWindow = new HappyWindow({ url: "https://bootleague.test/" });
  globalThis.document = activeWindow.document as unknown as Document;
  globalThis.window = activeWindow as unknown as Window & typeof globalThis;
  globalThis.HTMLButtonElement = activeWindow.HTMLButtonElement as unknown as typeof HTMLButtonElement;
  globalThis.HTMLElement = activeWindow.HTMLElement as unknown as typeof HTMLElement;
  globalThis.IntersectionObserver = MockIntersectionObserver as unknown as typeof IntersectionObserver;

  document.body.innerHTML = `
    <span id="engine"></span>
    <section id="link-tv-section"></section>
    <button id="link-tv-open"></button>
    <dialog id="link-tv-dialog"></dialog>
    <button id="link-tv-close"></button>
    <form id="link-tv-form"></form>
    <label id="link-tv-account-wrap"></label>
    <select id="link-tv-account"></select>
    <input id="link-tv-code" />
    <input id="link-tv-name" />
    <button id="link-tv-submit"></button>
    <p id="link-tv-status"></p>
    <button id="signout"></button>
    <p id="gate-public-note"></p>
    <details id="gate-manual-details"></details>
    <p id="agenda-add-wrap"></p>
    <button id="agenda-add-first"></button>
    <p id="pair-landing-notice"></p>
    <button id="settings-open"></button>
    <button id="theme"></button>
    <div id="boot"></div>
    <section id="gate-panel"></section>
    <section id="invite-panel"></section>
    <div id="invite-browser-notice"></div>
    <p id="invite-browser-notice-text"></p>
    <button id="invite-copy-link"></button>
    <form id="invite-redeem-form"></form>
    <input id="invite-redeem-name" />
    <button id="invite-redeem-submit"></button>
    <button id="invite-cancel"></button>
    <p id="invite-redeem-error"></p>
    <form id="gate"></form>
    <p id="gate-error"></p>
    <div id="app"></div>
    <div id="admin-mini-player" hidden>
      <span id="admin-mini-dot"></span>
      <span id="admin-mini-title"></span>
      <span id="admin-mini-status"></span>
      <button id="admin-mini-return"></button>
      <button id="admin-mini-stop"></button>
    </div>
    <section id="stage"></section>
    <p id="stage-kicker"></p>
    <p id="stage-peers"></p>
    <h1 id="stage-title"></h1>
    <div id="stage-frame"></div>
    <div id="stage-overlay"></div>
    <p id="overlay-kicker"></p>
    <p id="overlay-title"></p>
    <p id="overlay-detail"></p>
    <span id="overlay-rebuffer-pill"></span>
    <span id="overlay-rebuffer-status"></span>
    <button id="continue-watching"></button>
    <button id="overlay-play"></button>
    <button id="overlay-settings"></button>
    <button id="overlay-retry"></button>
    <button id="overlay-next-source"></button>
    <p id="stage-status"></p>
    <p id="clock"></p>
    <video id="video"></video>
    <div id="player-controls"></div>
    <button id="pc-play-pause"></button>
    <span id="pc-live"></span>
    <button id="pc-mute"></button>
    <input id="pc-volume" />
    <button id="fullscreen"></button>
    <button id="fullscreen-exit"></button>
    <button id="stop"></button>
    <div id="sources-wrap"></div>
    <button id="sources-toggle"></button>
    <span id="sources-toggle-dot"></span>
    <span id="sources-toggle-summary"></span>
    <span id="sources-toggle-action"></span>
    <div id="sources-panel"></div>
    <div id="sources"></div>
    <h2 id="desk-title"></h2>
    <p id="channel-count"></p>
    <div id="desk-tabs"></div>
    <button id="tab-channels"></button>
    <button id="tab-agenda"></button>
    <button id="tab-admin"></button>
    <div id="panel-channels"></div>
    <div id="panel-agenda"></div>
    <div id="panel-admin">
      <div id="admin-panel-slot">
        <div id="admin-tools">
          <div id="accounts-panel-slot"></div>
          <div id="devices-panel-slot"></div>
          <details id="add-drawer"></details>
          <details id="import-drawer"></details>
          <details id="m3u-sources-drawer"></details>
          <details id="manage-channels-drawer"></details>
          <details id="catalog-check-drawer"></details>
          <details id="diagnostics-drawer"></details>
        </div>
      </div>
    </div>
    <input id="search" />
    <div id="groups"></div>
    <div id="channel-subgroups" hidden></div>
    <p id="empty"></p>
    <p id="catalog-error"></p>
    <ul id="channels"></ul>
    <div id="channels-more-wrap" hidden><button id="channels-more-btn"></button></div>
    <form id="agenda-filters"></form>
    <div id="agenda-day-chips"></div>
    <div id="agenda-sport-chips"></div>
    <div id="agenda-competition-chips"></div>
    <p id="agenda-error"></p>
    <p id="agenda-empty"></p>
    <ul id="agenda-list"></ul>
    <details id="agenda-create-details"></details>
    <form id="agenda-create-form"></form>
    <p id="agenda-create-status"></p>
    <details id="agenda-import-details"></details>
    <form id="agenda-import-form"></form>
    <p id="agenda-import-status"></p>
    <dialog id="settings-dialog"></dialog>
    <h2 id="settings-title"></h2>
    <button id="settings-close"></button>
    <details id="session-drawer"></details>
    <p id="session-note"></p>
    <div id="settings-admin-slot"></div>
    <form id="add"></form>
    <p id="add-error"></p>
    <input id="import-file" />
    <form id="import-form"><textarea name="text"></textarea></form>
    <p id="import-result"></p>
    <section class="import-section"></section>
    <form id="m3u-source-form"></form>
    <p id="m3u-sources-status"></p>
    <p id="m3u-sources-empty"></p>
    <ul id="m3u-sources-list"></ul>
    <select id="catalog-check-mode"></select>
    <button id="catalog-check-run"></button>
    <p id="catalog-check-status"></p>
    <p id="catalog-check-summary"></p>
    <ul id="catalog-check-list"></ul>
    <section class="manage-channels-section"></section>
    <button id="logout"></button>
    <div id="diagnostics-panel"></div>
    <dialog id="channel-dialog"></dialog>
    <button id="channel-dialog-close"></button>
    <form id="edit-channel-form"></form>
    <div id="edit-channel-sports"></div>
    <p id="edit-channel-status"></p>
    <p id="edit-sources-status"></p>
    <ul id="edit-sources-list"></ul>
    <form id="add-source-form"></form>
    <p id="add-source-status"></p>
  `;
}

after(() => {
  if (activeWindow) {
    activeWindow.close();
    activeWindow = null;
  }
  globalThis.document = prevDocument;
  globalThis.window = prevWindow;
  globalThis.IntersectionObserver = prevIO;
  globalThis.HTMLButtonElement = prevHTMLButtonElement;
  globalThis.HTMLElement = prevHTMLElement;
});

describe("renderList: carga diferida de logos en catálogo de 86 canales", () => {
  it("no dispara fetchLogo para los 86 canales al pintar; solo carga los que entran en el viewport y respeta límite de cola", async () => {
    ensureMinimalChannelDom();
    const { renderList } = await import("../src/render-channels.ts");

    const state = createAppState();
    state.sessionRole = "lector";
    let catalog = state.catalog;
    for (let i = 1; i <= 86; i += 1) {
      const hex = i.toString(16).padStart(40, "a");
      const added = addChannel(catalog, {
        name: `Canal ${i}`,
        group: "DEPORTES",
        acestreamId: hex,
      });
      catalog = {
        ...added.catalog,
        channels: added.catalog.channels.map((ch) =>
          ch.id === added.channel.id
            ? { ...ch, logoUrl: `https://logos.example.test/ch-${i}.png` }
            : ch,
        ),
      };
    }
    state.catalog = catalog;

    let fetchedCount = 0;
    let inFlight = 0;
    let peakInFlight = 0;
    let blobSeq = 0;
    const loader = createLogoLoader({
      fetchLogo: async () => {
        fetchedCount += 1;
        inFlight += 1;
        peakInFlight = Math.max(peakInFlight, inFlight);
        await new Promise((r) => setTimeout(r, 2));
        inFlight -= 1;
        return new Blob(["png"], { type: "image/png" });
      },
      createObjectURL: () => `blob:lazy-${++blobSeq}`,
      revokeObjectURL: () => {},
    });

    renderList(state, {
      onPlayChannel: () => {},
      onEditChannel: () => {},
      onRemoveChannel: () => {},
      loadLogo: (url, signal, options) => loader.load(url, signal, options),
    });

    const io = MockIntersectionObserver.latest;
    assert.ok(io);
    assert.equal(io.observed.size, 86);
    // Antes de que ninguna fila entre en viewport, 0 peticiones a /v1/logo.
    assert.equal(fetchedCount, 0);

    // Simula un viewport inicial con 12 canales visibles (muy por debajo del límite 30/min).
    const first12 = [...io.observed].slice(0, 12);
    io.trigger(first12.map((el) => ({ target: el, isIntersecting: true })));
    await new Promise((r) => setTimeout(r, 40));

    assert.equal(fetchedCount, 12);
    assert.ok(peakInFlight <= 3);
    assert.equal(document.querySelectorAll("#channels img.channel-logo").length, 12);

    loader.dispose();
  });

  it("recupera automáticamente los placeholders visibles tras expirar Retry-After de un 429 sin re-scroll ni reintentar 404", async () => {
    ensureMinimalChannelDom();
    const { renderList } = await import("../src/render-channels.ts");

    const state = createAppState();
    state.sessionRole = "lector";
    let catalog = state.catalog;
    for (let i = 1; i <= 7; i += 1) {
      const hex = i.toString(16).padStart(40, "b");
      const added = addChannel(catalog, {
        name: `Canal ${i}`,
        group: "DEPORTES",
        acestreamId: hex,
      });
      catalog = {
        ...added.catalog,
        channels: added.catalog.channels.map((ch) =>
          ch.id === added.channel.id
            ? { ...ch, logoUrl: `https://logos.example.test/rec-${i}.png` }
            : ch,
        ),
      };
    }
    state.catalog = catalog;

    let trigger429Once = true;
    const callsByUrl = new Map<string, number>();
    let inFlight = 0;
    let peakInFlight = 0;
    let blobSeq = 0;

    const loader = createLogoLoader({
      maxConcurrent: 3,
      minRateLimitCooldownMs: 40,
      defaultRateLimitCooldownMs: 40,
      fetchLogo: async (url) => {
        callsByUrl.set(url, (callsByUrl.get(url) ?? 0) + 1);
        inFlight += 1;
        peakInFlight = Math.max(peakInFlight, inFlight);
        try {
          if (url.endsWith("rec-1.png")) {
            // Fallo definitivo 404 antes de ningún 429: no debe reintentarse tras el cooldown.
            throw new ApiError("No encontrado", 404, "not_found");
          }
          if (url.endsWith("rec-2.png") && trigger429Once) {
            trigger429Once = false;
            throw new ApiError("Demasiadas peticiones", 429, "rate_limited", undefined, 0);
          }
          await new Promise((r) => setTimeout(r, 2));
          return new Blob(["png"], { type: "image/png" });
        } finally {
          inFlight -= 1;
        }
      },
      createObjectURL: () => `blob:rec-${++blobSeq}`,
      revokeObjectURL: () => {},
    });

    renderList(state, {
      onPlayChannel: () => {},
      onEditChannel: () => {},
      onRemoveChannel: () => {},
      loadLogoResult: (url, signal, options) => loader.loadResult(url, signal, options),
      onLogoRateLimitClear: (listener) => loader.onRateLimitClear(listener),
    });

    const io = MockIntersectionObserver.latest;
    assert.ok(io);
    const all7 = [...io.observed];

    // 1) El canal 1 da 404 antes de que haya ningún 429.
    io.trigger([{ target: all7[0]!, isIntersecting: true }]);
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(callsByUrl.get("https://logos.example.test/rec-1.png"), 1);

    // 2) Entran en viewport los canales 2..7: rec-2 devuelve 429, activa cooldown de 40 ms y drena la cola.
    io.trigger(all7.slice(1).map((el) => ({ target: el, isIntersecting: true })));
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(loader.isRateLimited(), true);
    // Todavía no se cargan todos durante el cooldown.
    assert.ok(document.querySelectorAll("#channels img.channel-logo").length < 6);

    // 3) Esperamos a que expire el cooldown (sin ningún evento nuevo de IntersectionObserver).
    await new Promise((r) => setTimeout(r, 90));
    assert.equal(loader.isRateLimited(), false);
    assert.equal(document.querySelectorAll("#channels img.channel-logo").length, 6);
    assert.ok(peakInFlight <= 3);
    // El 404 previo (rec-1) no se reintentó al terminar el cooldown del 429.
    assert.equal(callsByUrl.get("https://logos.example.test/rec-1.png"), 1);

    loader.dispose();
  });

  it("no reintenta un 404 concurrente resuelto durante el enfriamiento de un 429 simultáneo", async () => {
    ensureMinimalChannelDom();
    const { renderList } = await import("../src/render-channels.ts");

    const state = createAppState();
    state.sessionRole = "lector";
    let catalog = state.catalog;
    for (let i = 1; i <= 7; i += 1) {
      const hex = i.toString(16).padStart(40, "c");
      const added = addChannel(catalog, {
        name: `Canal ${i}`,
        group: "DEPORTES",
        acestreamId: hex,
      });
      catalog = {
        ...added.catalog,
        channels: added.catalog.channels.map((ch) =>
          ch.id === added.channel.id
            ? { ...ch, logoUrl: `https://logos.example.test/conc-${i}.png` }
            : ch,
        ),
      };
    }
    state.catalog = catalog;

    let trigger429Once = true;
    const callsByUrl = new Map<string, number>();
    let releaseConcurrent404!: () => void;
    const waitConcurrent404 = new Promise<void>((resolve) => {
      releaseConcurrent404 = resolve;
    });
    let mark429Fired!: () => void;
    const when429Fired = new Promise<void>((resolve) => {
      mark429Fired = resolve;
    });
    let inFlight = 0;
    let peakInFlight = 0;
    let blobSeq = 0;

    const loader = createLogoLoader({
      maxConcurrent: 3,
      minRateLimitCooldownMs: 55,
      defaultRateLimitCooldownMs: 55,
      fetchLogo: async (url) => {
        callsByUrl.set(url, (callsByUrl.get(url) ?? 0) + 1);
        inFlight += 1;
        peakInFlight = Math.max(peakInFlight, inFlight);
        try {
          if (url.endsWith("conc-1.png") && trigger429Once) {
            trigger429Once = false;
            mark429Fired();
            throw new ApiError("Demasiadas peticiones", 429, "rate_limited", undefined, 0.055);
          }
          if (url.endsWith("conc-2.png")) {
            // Queda en vuelo mientras conc-1 activa el cooldown y responde 404 con isRateLimited() === true.
            await waitConcurrent404;
            throw new ApiError("No encontrado", 404, "not_found");
          }
          await new Promise((r) => setTimeout(r, 2));
          return new Blob(["png"], { type: "image/png" });
        } finally {
          inFlight -= 1;
        }
      },
      createObjectURL: () => `blob:conc-${++blobSeq}`,
      revokeObjectURL: () => {},
    });

    renderList(state, {
      onPlayChannel: () => {},
      onEditChannel: () => {},
      onRemoveChannel: () => {},
      loadLogoResult: (url, signal, options) => loader.loadResult(url, signal, options),
      onLogoRateLimitClear: (listener) => loader.onRateLimitClear(listener),
    });

    const io = MockIntersectionObserver.latest;
    assert.ok(io);
    const all7 = [...io.observed];

    // Entran los 7 canales a la vez: conc-1, conc-2 y conc-3 arrancan en paralelo (maxConcurrent=3);
    // conc-4..7 quedan en cola y son drenados al llegar el 429 de conc-1.
    io.trigger(all7.map((el) => ({ target: el, isIntersecting: true })));
    await when429Fired;
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(loader.isRateLimited(), true);

    // Ahora conc-2 devuelve 404 MIENTRAS el enfriamiento global está activo.
    releaseConcurrent404();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(loader.isRateLimited(), true);

    // Esperamos a que expire el enfriamiento sin volver a disparar IntersectionObserver.
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(loader.isRateLimited(), false);

    // Se recuperan conc-1 y los drenados conc-4..7 (total 6 logos con conc-3).
    assert.equal(document.querySelectorAll("#channels img.channel-logo").length, 6);
    assert.ok(peakInFlight <= 3);
    // El 404 concurrente (conc-2) NO se reintentó tras expirar el cooldown.
    assert.equal(callsByUrl.get("https://logos.example.test/conc-2.png"), 1);
    // El 429 (conc-1) sí se reintentó una vez al expirar.
    assert.equal(callsByUrl.get("https://logos.example.test/conc-1.png"), 2);

    loader.dispose();
  });
});
