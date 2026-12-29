import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildRelativeUrlWithViewState,
  DEFAULT_URL_VIEW_STATE,
  parseUrlViewState,
  syncUrlViewState,
} from "../src/url-state.ts";

describe("url-state (persistencia de pestaña y filtros en la URL)", () => {
  it("parsea valores válidos y aplica fallback seguro ante parámetros inválidos", () => {
    assert.deepEqual(parseUrlViewState(""), DEFAULT_URL_VIEW_STATE);
    assert.deepEqual(
      parseUrlViewState("?tab=agenda&section=sports&group=F%C3%BAtbol&sport=football&finished=1"),
      {
        tab: "agenda",
        section: "sports",
        group: "Fútbol",
        sport: "football",
        finished: true,
      },
    );
    assert.deepEqual(
      parseUrlViewState("?tab=invalid&section=nope&sport=curling&finished=0&token=secret"),
      DEFAULT_URL_VIEW_STATE,
    );
  });

  it("construye URLs limpias omitiendo valores por defecto y preservando #invite=", () => {
    const clean = buildRelativeUrlWithViewState(
      { pathname: "/", search: "?tab=agenda&sport=nba", hash: "#invite=tok123" },
      DEFAULT_URL_VIEW_STATE,
    );
    assert.equal(clean, "/#invite=tok123");

    const filtered = buildRelativeUrlWithViewState(
      { pathname: "/", search: "", hash: "#invite=tok123" },
      { tab: "agenda", section: "all", group: "Todos", sport: "f1", finished: true },
    );
    assert.equal(filtered, "/?tab=agenda&sport=f1&finished=1#invite=tok123");
    assert.equal(filtered.includes("token="), false);
  });

  it("syncUrlViewState evita entradas duplicadas en el historial", () => {
    const pushed: string[] = [];
    const replaced: string[] = [];
    const hist = {
      pushState: (_s: unknown, _t: string, url?: string | URL | null) => {
        pushed.push(String(url));
      },
      replaceState: (_s: unknown, _t: string, url?: string | URL | null) => {
        replaced.push(String(url));
      },
    };

    syncUrlViewState(
      { tab: "agenda", section: "all", group: "Todos", sport: "football", finished: false },
      "push",
      { pathname: "/", search: "?tab=agenda&sport=football", hash: "" },
      hist,
    );
    assert.deepEqual(pushed, []);

    syncUrlViewState(
      { tab: "agenda", section: "all", group: "Todos", sport: "nba", finished: false },
      "push",
      { pathname: "/", search: "?tab=agenda&sport=football", hash: "" },
      hist,
    );
    assert.deepEqual(pushed, ["/?tab=agenda&sport=nba"]);

    syncUrlViewState(
      DEFAULT_URL_VIEW_STATE,
      "replace",
      { pathname: "/", search: "?tab=agenda", hash: "" },
      hist,
    );
    assert.deepEqual(replaced, ["/"]);
  });
});
