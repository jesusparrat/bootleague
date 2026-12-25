import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Catalog, Channel, Source } from "@bootleague/domain";
import { LAST_CHANNEL_KEY } from "../src/constants.ts";
import {
  clearLastChannel,
  readLastChannel,
  resolveContinueTarget,
  writeLastChannel,
} from "../src/continue-watching.ts";

const ACE = "b".repeat(40);

const CHANNEL: Channel = {
  id: "11111111-1111-4111-8111-111111111111",
  name: "Canal guardado",
  aliases: [],
  group: "Test",
  broadcaster: null,
  sports: [],
};

function aceSource(id: string): Source {
  return {
    id,
    channelId: CHANNEL.id,
    acestreamId: ACE,
    quality: "HD",
    label: null,
    priority: 0,
    health: { checks: 0, ok: 0, lastOkAt: null },
  };
}

function directHls(id: string): Source {
  return {
    id,
    channelId: CHANNEL.id,
    acestreamId: "",
    kind: "hls",
    hlsUrl: "https://example.test/live.m3u8",
    quality: null,
    label: null,
    priority: 1,
    health: { checks: 0, ok: 0, lastOkAt: null },
  };
}

function catalog(sources: Source[]): Catalog {
  return { version: 1, channels: [CHANNEL], sources, events: [] };
}

class MemoryStorage implements Storage {
  private data = new Map<string, string>();
  get length() {
    return this.data.size;
  }
  clear() {
    this.data.clear();
  }
  getItem(key: string) {
    return this.data.get(key) ?? null;
  }
  key(index: number) {
    return [...this.data.keys()][index] ?? null;
  }
  removeItem(key: string) {
    this.data.delete(key);
  }
  setItem(key: string, value: string) {
    this.data.set(key, value);
  }
}

class ThrowingStorage implements Storage {
  get length() {
    return 0;
  }
  clear() {
    throw new Error("bloqueado");
  }
  getItem() {
    throw new Error("bloqueado");
  }
  key() {
    return null;
  }
  removeItem() {
    throw new Error("bloqueado");
  }
  setItem() {
    throw new Error("bloqueado");
  }
}

describe("continuar viendo", () => {
  it("valida la forma al leer", () => {
    const storage = new MemoryStorage();
    storage.setItem(LAST_CHANNEL_KEY, JSON.stringify({ channelId: CHANNEL.id, sourceId: "s1" }));
    assert.deepEqual(readLastChannel(storage), { channelId: CHANNEL.id, sourceId: "s1" });
    storage.setItem(LAST_CHANNEL_KEY, "{");
    assert.equal(readLastChannel(storage), null);
    storage.setItem(LAST_CHANNEL_KEY, JSON.stringify({ channelId: 1 }));
    assert.equal(readLastChannel(storage), null);
  });

  it("no lanza si el almacenamiento falla", () => {
    const blocked = new ThrowingStorage();
    assert.equal(readLastChannel(blocked), null);
    writeLastChannel({ channelId: "c", sourceId: "s" }, blocked);
    clearLastChannel(blocked);
  });

  it("resuelve fuente guardada o la primera Acestream reproducible", () => {
    const sAce = aceSource("ace-1");
    const sHls = directHls("hls-1");
    const cat = catalog([sAce, sHls]);
    const fromHls = resolveContinueTarget(cat, { channelId: CHANNEL.id, sourceId: sHls.id });
    assert.equal(fromHls?.source.id, sAce.id);
    const fromAce = resolveContinueTarget(cat, { channelId: CHANNEL.id, sourceId: sAce.id });
    assert.equal(fromAce?.source.id, sAce.id);
  });

  it("ignora canal ausente o sin fuentes reproducibles", () => {
    const cat = catalog([directHls("only-hls")]);
    assert.equal(resolveContinueTarget(cat, { channelId: CHANNEL.id, sourceId: "only-hls" }), null);
    assert.equal(resolveContinueTarget(cat, { channelId: "missing", sourceId: "x" }), null);
  });
});