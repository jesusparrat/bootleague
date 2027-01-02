import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { addChannel, recordSourceHealth } from "@bootleague/domain";
import { createAppState } from "../src/app-state.ts";

class StubEl {
  hidden = false;
  textContent = "";
  dataset: Record<string, string> = {};
  title = "";
  className = "";
  disabled = false;
  children: StubEl[] = [];
  private attrs = new Map<string, string>();
  setAttribute(name: string, value: string) {
    this.attrs.set(name, value);
  }
  getAttribute(name: string) {
    return this.attrs.get(name) ?? null;
  }
  addEventListener() { /* noop */ }
  removeEventListener() { /* noop */ }
  append(...nodes: StubEl[]) {
    this.children.push(...nodes);
  }
  replaceChildren(...nodes: StubEl[]) {
    this.children = [...nodes];
  }
  contains() {
    return false;
  }
  querySelector() {
    return null;
  }
  focus() { /* noop */ }
}

function collectText(node: StubEl): string {
  return [node.textContent, ...node.children.map(collectText)].filter(Boolean).join(" ");
}

const bySelector = new Map<string, StubEl>();
function getEl(selector: string): StubEl {
  let el = bySelector.get(selector);
  if (!el) {
    el = new StubEl();
    bySelector.set(selector, el);
  }
  return el;
}

Object.defineProperty(globalThis, "document", {
  value: {
    querySelector: (selector: string) => getEl(selector),
    createElement: () => new StubEl(),
    addEventListener: () => { /* noop */ },
  },
  configurable: true,
});

Object.defineProperty(globalThis, "localStorage", {
  value: {
    getItem: () => null,
    setItem: () => { /* noop */ },
    removeItem: () => { /* noop */ },
  },
  configurable: true,
});

Object.defineProperty(globalThis, "sessionStorage", {
  value: {
    getItem: () => null,
    setItem: () => { /* noop */ },
    removeItem: () => { /* noop */ },
  },
  configurable: true,
});

const { renderStage } = await import("../src/render-stage.ts");

function buildSampleState(role: "lector" | "admin") {
  const state = createAppState();
  state.sessionRole = role;
  const added = addChannel(state.catalog, {
    name: "Red Alfa 1",
    group: "Deportes",
    acestreamId: "a".repeat(40),
    quality: "FHD",
  });
  let catalog = added.catalog;
  catalog = {
    ...catalog,
    sources: catalog.sources.map((s) => ({
      ...s,
      label: "Proveedor Interno Demo",
      origin: "m3u-privado",
    })),
  };
  const added2 = addChannel(catalog, {
    name: "Red Alfa 1",
    group: "Deportes",
    acestreamId: "b".repeat(40),
    quality: "HD",
  });
  catalog = {
    ...added2.catalog,
    sources: added2.catalog.sources.map((s) =>
      s.id === added2.source.id ? { ...s, label: "Backup Raw Provider" } : s,
    ),
  };
  // Marcar la fuente 2 con 0/2 para verificar etiqueta "Alternativa" (sin "Fallback").
  catalog = recordSourceHealth(catalog, added2.source.id, false).catalog;
  catalog = recordSourceHealth(catalog, added2.source.id, false).catalog;

  state.catalog = catalog;
  state.activeChannelId = added.channel.id;
  state.activeSourceId = added.source.id;
  state.playerState = {
    phase: "playing",
    message: "Señal en marcha.",
    telemetry: { status: "dl", peers: 5, progress: 100, speedDown: 1475 },
    hasPlayedCurrentGeneration: true,
    rebufferStalled: false,
    rebufferAnnounced: false,
  };
  return state;
}

describe("renderStage: separación de jerga técnica entre lector y admin", () => {
  it("oculta nombres internos M3U, pares, origin y la palabra Fallback a lectores y no duplica Fuente 1 de 2", () => {
    const state = buildSampleState("lector");
    renderStage(state, { onPickSource: () => {} });

    const stagePeers = getEl("#stage-peers");
    const stageStatus = getEl("#stage-status");
    const sourcesSummary = getEl("#sources-toggle-summary");
    const sourcesContainer = getEl("#sources");

    assert.equal(stagePeers.hidden, true);
    assert.equal(stagePeers.textContent, "");
    assert.equal(stageStatus.textContent, "");
    assert.equal(sourcesSummary.textContent, "Fuente 1 de 2");

    const chipsText = collectText(sourcesContainer);
    assert.ok(chipsText.includes("Fuente 1 · Principal"));
    assert.ok(chipsText.includes("Fuente 2"));
    assert.ok(chipsText.includes("Alternativa"));
    assert.equal(chipsText.includes("Proveedor Interno Demo"), false);
    assert.equal(chipsText.includes("Backup Raw Provider"), false);
    assert.equal(chipsText.includes("m3u-privado"), false);
    assert.equal(chipsText.includes("Fallback"), false);
  });

  it("mantiene pares, etiqueta de fuente y origen visibles para admin", () => {
    const state = buildSampleState("admin");
    renderStage(state, { onPickSource: () => {} });

    const stagePeers = getEl("#stage-peers");
    const sourcesSummary = getEl("#sources-toggle-summary");
    const sourcesContainer = getEl("#sources");

    assert.equal(stagePeers.hidden, false);
    assert.equal(stagePeers.textContent, "5 pares");
    assert.match(sourcesSummary.textContent, /^Fuente 1 de 2 \(/);

    const chipsText = collectText(sourcesContainer);
    assert.ok(chipsText.includes("Proveedor Interno Demo"));
    assert.ok(chipsText.includes("Backup Raw Provider"));
    assert.ok(chipsText.includes("m3u-privado"));
    assert.ok(chipsText.includes("Alternativa"));
    assert.equal(chipsText.includes("Fallback"), false);
  });
});
