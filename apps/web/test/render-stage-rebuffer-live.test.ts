import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { addChannel } from "@bootleague/domain";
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

const bySelector = new Map<string, StubEl>();
function getEl(selector: string): StubEl {
  let el = bySelector.get(selector);
  if (!el) {
    el = new StubEl();
    bySelector.set(selector, el);
  }
  return el;
}

const liveStatusWrites: string[] = [];
let liveStatusValue = "";
const liveStatusEl = new StubEl();
Object.defineProperty(liveStatusEl, "textContent", {
  get() {
    return liveStatusValue;
  },
  set(value: string) {
    liveStatusWrites.push(value);
    liveStatusValue = value;
  },
  configurable: true,
});
bySelector.set("#overlay-rebuffer-status", liveStatusEl);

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

describe("renderStage: región viva de rebuffering idempotente", () => {
  it("solo muta textContent una vez al anunciar y una vez al salir del episodio", () => {
    const state = createAppState();
    const added = addChannel(state.catalog, {
      name: "Canal prueba",
      group: "Deportes",
      acestreamId: "a".repeat(40),
    });
    state.catalog = added.catalog;
    state.activeChannelId = added.channel.id;
    state.activeSourceId = added.source.id;
    const actions = { onPickSource: () => { /* noop */ } };

    // Inicio de rebuffering antes del umbral de anuncio (1500 ms)
    state.playerState = {
      phase: "buffering",
      message: "Esperando buffer.",
      telemetry: { status: "buf", peers: 3, progress: null, speedDown: 40 },
      hasPlayedCurrentGeneration: true,
      rebufferStalled: false,
      rebufferAnnounced: false,
    };
    renderStage(state, actions);
    assert.deepEqual(liveStatusWrites, []);

    // Llega el anuncio (1500 ms)
    state.playerState = {
      ...state.playerState,
      rebufferAnnounced: true,
    };
    renderStage(state, actions);
    assert.deepEqual(liveStatusWrites, ["Esperando buffer..."]);

    // Polls de telemetría sucesivos y paso a corte prolongado (4500 ms): sin nuevas mutaciones
    for (const peers of [4, 5, 2]) {
      state.playerState = {
        ...state.playerState,
        rebufferStalled: peers === 2,
        telemetry: { status: "buf", peers, progress: null, speedDown: 20 },
      };
      renderStage(state, actions);
    }
    assert.deepEqual(liveStatusWrites, ["Esperando buffer..."]);

    // Recupera playing: se limpia una sola vez
    state.playerState = {
      phase: "playing",
      message: "Señal en marcha.",
      telemetry: { status: "dl", peers: 6, progress: 100, speedDown: 450 },
      hasPlayedCurrentGeneration: true,
      rebufferStalled: false,
      rebufferAnnounced: false,
    };
    renderStage(state, actions);
    assert.deepEqual(liveStatusWrites, ["Esperando buffer...", ""]);

    // Siguientes polls en playing: sin mutaciones extra
    state.playerState = {
      ...state.playerState,
      telemetry: { status: "dl", peers: 7, progress: 100, speedDown: 500 },
    };
    renderStage(state, actions);
    assert.deepEqual(liveStatusWrites, ["Esperando buffer...", ""]);
  });
});
