import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildRelativeUrlWithViewState,
  DEFAULT_URL_VIEW_STATE,
  parseUrlViewState,
  syncUrlViewState,
} from "../src/url-state.ts";

describe("url-state (persistencia de pestaña y filtros en la URL con retrocompatibilidad)", () => {
  it("parsea valores nuevos válidos y aplica fallback seguro ante parámetros inválidos", () => {
    assert.deepEqual(parseUrlViewState(""), DEFAULT_URL_VIEW_STATE);
    assert.deepEqual(
      parseUrlViewState(
        "?tab=agenda&category=motor&day=tomorrow&sportGroup=basketball&competition=Liga%20Endesa&from=2026-12-30&to=2026-12-31&finished=1",
      ),
      {
        tab: "agenda",
        category: "motor",
        section: "all",
        group: "Todos",
        day: "tomorrow",
        sportGroup: "basketball",
        competition: "liga-endesa",
        from: "2026-12-30",
        to: "2026-12-31",
        finished: true,
      },
    );
    assert.deepEqual(
      parseUrlViewState("?tab=admin"),
      { ...DEFAULT_URL_VIEW_STATE, tab: "admin" },
    );
    assert.deepEqual(
      parseUrlViewState("?tab=invalid&section=nope&sport=curling&day=nextweek&from=2026-02-31&to=bad&finished=0&token=secret"),
      DEFAULT_URL_VIEW_STATE,
    );
  });

  it("mantiene retrocompatibilidad con URLs antiguas (?sport=f1|motogp|nba|football, section, group)", () => {
    assert.deepEqual(
      parseUrlViewState("?tab=agenda&sport=f1&finished=1"),
      {
        ...DEFAULT_URL_VIEW_STATE,
        tab: "agenda",
        sportGroup: "motor",
        competition: "f1",
        finished: true,
      },
    );
    assert.deepEqual(
      parseUrlViewState("?tab=agenda&sport=motogp"),
      {
        ...DEFAULT_URL_VIEW_STATE,
        tab: "agenda",
        sportGroup: "motor",
        competition: "motogp",
      },
    );
    assert.deepEqual(
      parseUrlViewState("?tab=agenda&sport=nba"),
      {
        ...DEFAULT_URL_VIEW_STATE,
        tab: "agenda",
        sportGroup: "basketball",
        competition: "nba",
      },
    );
    assert.deepEqual(
      parseUrlViewState("?tab=agenda&sport=football&group=F%C3%BAtbol"),
      {
        ...DEFAULT_URL_VIEW_STATE,
        tab: "agenda",
        category: "football",
        sportGroup: "football",
      },
    );
    assert.deepEqual(
      parseUrlViewState("?section=tdt"),
      {
        ...DEFAULT_URL_VIEW_STATE,
        category: "tdt",
      },
    );
    assert.deepEqual(
      parseUrlViewState("?category=other-sports"),
      {
        ...DEFAULT_URL_VIEW_STATE,
        category: "multisport",
      },
    );
    assert.deepEqual(
      parseUrlViewState("?category=eurosport"),
      {
        ...DEFAULT_URL_VIEW_STATE,
        category: "eurosport",
      },
    );
    assert.deepEqual(
      parseUrlViewState("?category=usa"),
      {
        ...DEFAULT_URL_VIEW_STATE,
        category: "usa",
      },
    );
    assert.deepEqual(
      parseUrlViewState("?favorite=1"),
      {
        ...DEFAULT_URL_VIEW_STATE,
        category: "favorites",
      },
    );
  });

  it("construye URLs limpias omitiendo valores por defecto, limpiando legacy contradictorio y preservando #invite= y ajenos", () => {
    const clean = buildRelativeUrlWithViewState(
      { pathname: "/", search: "?tab=agenda&sport=nba&utm=keep", hash: "#invite=tok123" },
      DEFAULT_URL_VIEW_STATE,
    );
    assert.equal(clean, "/?utm=keep#invite=tok123");

    const filtered = buildRelativeUrlWithViewState(
      { pathname: "/", search: "?sport=f1", hash: "#invite=tok123" },
      {
        ...DEFAULT_URL_VIEW_STATE,
        tab: "agenda",
        day: "all",
        sportGroup: "motor",
        competition: "f1",
        from: "2026-12-30",
        to: "2026-12-31",
        finished: true,
      },
    );
    assert.equal(
      filtered,
      "/?tab=agenda&day=all&sportGroup=motor&competition=f1&from=2026-12-30&to=2026-12-31&finished=1#invite=tok123",
    );
    assert.equal(filtered.includes("sport="), false);
    assert.equal(filtered.includes("token="), false);

    // Al volver a la pestaña Canales, los filtros de Agenda no contaminan la URL
    const channelsClean = buildRelativeUrlWithViewState(
      { pathname: "/", search: "?tab=agenda&sportGroup=basketball&day=tomorrow", hash: "" },
      { ...DEFAULT_URL_VIEW_STATE, tab: "channels", sportGroup: "basketball", day: "tomorrow" },
    );
    assert.equal(channelsClean, "/");

    // Al pasar de Canales filtrado a Agenda o Admin, los filtros de Canales tampoco contaminan la URL
    const agendaClean = buildRelativeUrlWithViewState(
      { pathname: "/", search: "?category=football", hash: "" },
      { ...DEFAULT_URL_VIEW_STATE, tab: "agenda", category: "football" },
    );
    assert.equal(agendaClean, "/?tab=agenda");

    const adminClean = buildRelativeUrlWithViewState(
      { pathname: "/", search: "?category=multisport", hash: "" },
      { ...DEFAULT_URL_VIEW_STATE, tab: "admin", category: "multisport" },
    );
    assert.equal(adminClean, "/?tab=admin");

    // Round-trip completo
    const reparsed = parseUrlViewState(filtered.slice(1, filtered.indexOf("#")));
    assert.deepEqual(reparsed, {
      ...DEFAULT_URL_VIEW_STATE,
      tab: "agenda",
      day: "all",
      sportGroup: "motor",
      competition: "f1",
      from: "2026-12-30",
      to: "2026-12-31",
      finished: true,
    });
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
      { ...DEFAULT_URL_VIEW_STATE, tab: "agenda", sportGroup: "football" },
      "push",
      { pathname: "/", search: "?tab=agenda&sportGroup=football", hash: "" },
      hist,
    );
    assert.deepEqual(pushed, []);

    syncUrlViewState(
      { ...DEFAULT_URL_VIEW_STATE, tab: "agenda", sportGroup: "basketball", competition: "nba" },
      "push",
      { pathname: "/", search: "?tab=agenda&sportGroup=football", hash: "" },
      hist,
    );
    assert.deepEqual(pushed, ["/?tab=agenda&sportGroup=basketball&competition=nba"]);

    syncUrlViewState(
      DEFAULT_URL_VIEW_STATE,
      "replace",
      { pathname: "/", search: "?tab=admin", hash: "" },
      hist,
    );
    assert.deepEqual(replaced, ["/"]);
  });
});
