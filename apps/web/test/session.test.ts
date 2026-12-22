import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { TOKEN_KEY } from "../src/constants.ts";
import { clearToken, loadToken, saveToken, type SessionStores } from "../src/session.ts";

function memory() {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
  };
}

function stores() {
  const local = memory();
  const session = memory();
  return { local, session, both: { local, session } as SessionStores };
}

describe("persistencia de la clave", () => {
  it("recordar guarda en localStorage y deja limpio sessionStorage", () => {
    const s = stores();
    s.session.setItem(TOKEN_KEY, "vieja");
    saveToken("abc", true, s.both);
    assert.equal(s.local.getItem(TOKEN_KEY), "abc");
    assert.equal(s.session.getItem(TOKEN_KEY), null);
    assert.equal(loadToken(s.both), "abc");
  });

  it("no recordar usa sessionStorage y limpia localStorage", () => {
    const s = stores();
    s.local.setItem(TOKEN_KEY, "vieja");
    saveToken("abc", false, s.both);
    assert.equal(s.session.getItem(TOKEN_KEY), "abc");
    assert.equal(s.local.getItem(TOKEN_KEY), null);
    assert.equal(loadToken(s.both), "abc");
  });

  it("salir limpia ambos almacenes", () => {
    const s = stores();
    s.local.setItem(TOKEN_KEY, "a");
    s.session.setItem(TOKEN_KEY, "b");
    clearToken(s.both);
    assert.equal(loadToken(s.both), null);
  });

  it("sin nada guardado devuelve null", () => {
    assert.equal(loadToken(stores().both), null);
  });
});
