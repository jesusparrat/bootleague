import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import { Window } from "happy-dom";

import { APP_SHELL_FULL_HTML } from "../src/app-shell.ts";

const webRoot = path.resolve(import.meta.dirname, "..");

function setupDom(): () => void {
  const html = readFileSync(path.join(webRoot, "index.html"), "utf8");
  const win = new Window({ url: "http://127.0.0.1:4173/" });
  win.document.write(html);
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevHTMLElement = globalThis.HTMLElement;
  const prevHTMLButtonElement = globalThis.HTMLButtonElement;
  const prevHTMLInputElement = globalThis.HTMLInputElement;
  const prevHTMLImageElement = globalThis.HTMLImageElement;

  Object.defineProperty(globalThis, "window", { value: win, configurable: true });
  Object.defineProperty(globalThis, "document", { value: win.document, configurable: true });
  Object.defineProperty(globalThis, "HTMLElement", { value: win.HTMLElement, configurable: true });
  Object.defineProperty(globalThis, "HTMLButtonElement", { value: win.HTMLButtonElement, configurable: true });
  Object.defineProperty(globalThis, "HTMLInputElement", { value: win.HTMLInputElement, configurable: true });
  Object.defineProperty(globalThis, "HTMLImageElement", { value: win.HTMLImageElement, configurable: true });

  return () => {
    Object.defineProperty(globalThis, "window", { value: prevWindow, configurable: true });
    Object.defineProperty(globalThis, "document", { value: prevDocument, configurable: true });
    Object.defineProperty(globalThis, "HTMLElement", { value: prevHTMLElement, configurable: true });
    Object.defineProperty(globalThis, "HTMLButtonElement", { value: prevHTMLButtonElement, configurable: true });
    Object.defineProperty(globalThis, "HTMLInputElement", { value: prevHTMLInputElement, configurable: true });
    Object.defineProperty(globalThis, "HTMLImageElement", { value: prevHTMLImageElement, configurable: true });
    void win.happyDOM.close();
  };
}

let teardown: (() => void) | null = null;
afterEach(() => {
  teardown?.();
  teardown = null;
});

describe("wave 8b3: integración PWA y cierre P2", () => {
  it("renderList carga logos por logo-loader (blob:) sin exponer src externo", async () => {
    teardown = setupDom();
    const { createAppState } = await import("../src/app-state.ts");
    const { renderList } = await import(`../src/render-channels.ts?case=${Date.now()}`);

    const state = createAppState();
    state.catalog = {
      version: 1,
      channels: [
        {
          id: "ch-1",
          name: "Canal con logo",
          group: "Deportes",
          broadcaster: null,
          aliases: [],
          sports: [],
          logoUrl: "https://example.com/logo-ok.png",
        },
        {
          id: "ch-2",
          name: "Canal fallo logo",
          group: "Deportes",
          broadcaster: null,
          aliases: [],
          sports: [],
          logoUrl: "https://example.com/logo-fail.png",
        },
      ],
      sources: [
        {
          id: "src-1",
          channelId: "ch-1",
          kind: "acestream",
          acestreamId: "a".repeat(40),
          url: null,
          label: null,
          quality: "HD",
          priority: 0,
          enabled: true,
          health: { ok: 0, fail: 0, lastOkAt: null, lastFailAt: null },
        },
        {
          id: "src-2",
          channelId: "ch-2",
          kind: "acestream",
          acestreamId: "b".repeat(40),
          url: null,
          label: null,
          quality: "SD",
          priority: 0,
          enabled: true,
          health: { ok: 0, fail: 0, lastOkAt: null, lastFailAt: null },
        },
      ],
      events: [],
    };

    const requested: string[] = [];
    renderList(state, {
      onPlayChannel() {},
      onEditChannel() {},
      onRemoveChannel() {},
      async loadLogo(url) {
        requested.push(url);
        if (url.includes("logo-ok")) return "blob:http://127.0.0.1/logo-ok";
        return null;
      },
    });

    // Nunca se asigna URL externa directa a un <img>.
    const imgsBefore = Array.from(document.querySelectorAll("#channels img"));
    assert.equal(imgsBefore.length, 0);

    await new Promise((resolve) => setTimeout(resolve, 20));

    assert.deepEqual(requested, [
      "https://example.com/logo-ok.png",
      "https://example.com/logo-fail.png",
    ]);

    const imgsAfter = Array.from(document.querySelectorAll("#channels img"));
    assert.equal(imgsAfter.length, 1);
    assert.equal(imgsAfter[0]?.getAttribute("src"), "blob:http://127.0.0.1/logo-ok");

    const fallbacks = Array.from(document.querySelectorAll("#channels .channel-logo-fallback"));
    assert.equal(fallbacks.length, 1);
  });

  it("main.ts, authenticated-app.ts, index.html y package.json cumplen los cables de wave 8b3 y P2", () => {
    const mainTs = readFileSync(path.join(webRoot, "src/main.ts"), "utf8");
    const authAppTs = readFileSync(path.join(webRoot, "src/authenticated-app.ts"), "utf8");
    const combinedTs = `${mainTs}\n${authAppTs}`;
    const indexHtml = readFileSync(path.join(webRoot, "index.html"), "utf8");
    const fullHtml = `${indexHtml}\n${APP_SHELL_FULL_HTML}`;
    const pkgJson = JSON.parse(readFileSync(path.join(webRoot, "package.json"), "utf8")) as {
      dependencies?: Record<string, string>;
    };

    assert.match(mainTs, /import "\.\/devices-panel\.css";/);
    assert.match(combinedTs, /createDevicesPanel\(/);
    assert.match(combinedTs, /createLogoLoader\(/);
    assert.match(combinedTs, /suggestDeviceName\(/);
    assert.match(combinedTs, /querySelector<HTMLElement>\("\.pc-btn-label"\)/);

    assert.match(fullHtml, /id="devices-panel-slot"/);
    assert.match(indexHtml, /id="invite-redeem-name"/);
    assert.doesNotMatch(fullHtml, /id="pair-redeem-form"/);
    assert.equal(pkgJson.dependencies?.["@fontsource-variable/doto"], undefined);
  });
});
