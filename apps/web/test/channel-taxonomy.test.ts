import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { matchChannelsForEvent, type AgendaEvent, type Channel, type Source } from "@bootleague/domain";
import {
  buildChannelListView,
  classifyChannel,
  detectSecondaryDial,
  SECONDARY_DIAL_RULES,
  TDT_ALLOWLIST,
} from "../src/channel-taxonomy.ts";

function makeFixtureChannel(
  id: string,
  name: string,
  group: string,
  extra: Partial<Channel> = {},
): { channel: Channel; source: Source } {
  const channel: Channel = {
    id,
    name,
    group,
    aliases: [],
    broadcaster: null,
    sports: [],
    ...extra,
  };
  const source: Source = {
    id: `src-${id}`,
    channelId: id,
    acestreamId: id.padEnd(40, "0").slice(0, 40),
    quality: "FHD",
    label: null,
    priority: 0,
    health: { checks: 0, ok: 0, lastOkAt: null },
  };
  return { channel, source };
}

describe("channel-taxonomy (clasificación pura, whitelist TDT, prioridad y canales secundarios)", () => {
  it("clasifica categorías principales, separa USA/Int. y TDT, y soporta multi-categoría", () => {
    const cases: Array<[Channel, string, string[]]> = [
      [makeFixtureChannel("c1", "Estadio Liga", "LIGA").channel, "football", ["football"]],
      [makeFixtureChannel("c2", "Copa Campeones", "LIGA DE CAMPEONES").channel, "football", ["football"]],
      [makeFixtureChannel("c5", "Circuito F1", "MOTOR").channel, "motor", ["motor"]],
      [makeFixtureChannel("c6", "Pista MotoGP", "MOTOR").channel, "motor", ["motor"]],
      [makeFixtureChannel("c7", "Cancha Baloncesto", "BALONCESTO").channel, "basketball", ["basketball"]],
      [makeFixtureChannel("c8", "NBA TV", "BALONCESTO").channel, "basketball", ["basketball", "usa"]],
      [makeFixtureChannel("c11", "Pista Tenis", "TENIS").channel, "multisport", ["multisport"]],
      [makeFixtureChannel("c12", "Arena Deportes", "DEPORTES").channel, "multisport", ["multisport"]],
      [makeFixtureChannel("c13", "Club Golf", "DEPORTES").channel, "multisport", ["multisport"]],
      [makeFixtureChannel("c14b", "Red Norte 1", "USA").channel, "usa", ["usa"]],
      [makeFixtureChannel("c15", "La 1", "TDT", { section: "tdt" }).channel, "tdt", ["tdt"]],
      [makeFixtureChannel("c16", "Teledeporte", "TDT", { section: "tdt" }).channel, "tdt", ["tdt"]],
      [makeFixtureChannel("c17", "Telecinco", "TDT", { section: "tdt" }).channel, "tdt", ["tdt"]],
      [makeFixtureChannel("c18", "Canal Infantil Norte", "ENTRETENIMIENTO").channel, "other", ["other"]],
    ];

    for (const [ch, expectedCategory, expectedCategories] of cases) {
      const cls = classifyChannel(ch);
      assert.equal(cls.category, expectedCategory, `Categoría primaria inesperada para ${ch.name}`);
      assert.deepEqual(cls.categories, expectedCategories, `Multi-categorías inesperadas para ${ch.name}`);
    }
  });

  it("limita TDT_ALLOWLIST a la lista positiva de TDT gratuita y rechaza cadenas fuera de la lista", () => {
    assert.deepEqual(
      [...TDT_ALLOWLIST].sort(),
      [
        "esport 3",
        "esport3",
        "la 1",
        "la otra",
        "la1",
        "mega",
        "real madrid tv",
        "telecinco",
        "teledeporte",
      ],
    );

    // Canales TDT autorizados y sus variantes de espaciado
    for (const name of [
      "La 1",
      "La1",
      "Teledeporte",
      "Telecinco",
      "Mega",
      "Real Madrid TV",
      "Esport3",
      "Esport 3",
      "La Otra",
    ]) {
      const ch = makeFixtureChannel(`tdt-ok-${name}`, name, "TDT", { section: "tdt" }).channel;
      assert.equal(classifyChannel(ch).category, "tdt", `${name} debe clasificarse como TDT`);
    }

    // Canales ajenos NO entran automáticamente en TDT aunque tengan grupo/section TDT
    for (const name of [
      "Canal Local 2",
      "Canal Autonómico Sur",
      "Canal Noticias 24",
      "Canal Cine Clásico",
      "Canal Juvenil",
      "Canal Cultura",
    ]) {
      const ch = makeFixtureChannel(`tdt-no-${name}`, name, "TDT", { section: "tdt" }).channel;
      assert.notEqual(classifyChannel(ch).category, "tdt", `${name} NO debe entrar en TDT sin figurar en la allowlist`);
    }
  });

  it("detecta canales secundarios por familia explícita y aplica fail-open en desconocidos o 4K", () => {
    assert.ok(SECONDARY_DIAL_RULES.length >= 1);
    const seenKeys = new Set<string>();
    for (const rule of SECONDARY_DIAL_RULES) {
      assert.ok(rule.familyKey.length > 0);
      assert.ok(rule.minSecondaryNumber >= 2);
      assert.equal(seenKeys.has(rule.familyKey), false, `familyKey duplicado: ${rule.familyKey}`);
      seenKeys.add(rule.familyKey);
    }

    // Secundarios positivos en familias de producción ya existentes
    for (const name of ["Eurosport 3", "Eurosport 4", "Eurosport 10"]) {
      const match = detectSecondaryDial(name);
      assert.equal(match.isSecondary, true, `${name} debe ser secundario`);
      assert.equal(match.familyKey, "eurosport-multidial");
    }

    // Principales y fail-open (NO plegar)
    for (const name of [
      "Eurosport 1",
      "Eurosport 2",
      "Estadio Liga",
      "Estadio Liga 2",
      "Circuito F1 4K",
      "Canal Local 2",
      "Canal Deportivo 7",
    ]) {
      assert.equal(detectSecondaryDial(name).isSecondary, false, `${name} NO debe ser secundario`);
    }
  });

  it("ordena principales primero, pliega secundarios con N exacto, soporta favoritos/búsqueda/activo y nunca muta el catálogo", () => {
    const entries = [
      makeFixtureChannel("multi10", "Eurosport 10", "EUROSPORT"),
      makeFixtureChannel("multi3", "Eurosport 3", "EUROSPORT"),
      makeFixtureChannel("liga1", "Estadio Liga", "LIGA", { order: 1 }),
      makeFixtureChannel("arena2", "Arena 2", "DEPORTES", { order: 2 }),
      makeFixtureChannel("arena1", "Arena 1", "DEPORTES", { order: 1 }),
      makeFixtureChannel("multi4", "Eurosport 4", "EUROSPORT"),
      makeFixtureChannel("f1", "Circuito F1", "MOTOR"),
      makeFixtureChannel("tdt1", "La 1", "TDT"),
    ];
    const channels = entries.map((e) => e.channel);
    const sources = entries.map((e) => e.source);
    const snapshotBefore = JSON.stringify(channels);

    const view = buildChannelListView({
      channels,
      sourcesForChannel: (id) => sources.filter((s) => s.channelId === id),
      pickPrimarySource: (list) => list[0],
      favoriteChannelIds: new Set(),
      category: "all",
      query: "",
      activeChannelId: null,
      expandedSecondary: false,
    });

    // Ninguna mutación del catálogo
    assert.equal(JSON.stringify(channels), snapshotBefore);

    // 3 secundarios plegados: Eurosport 10, Eurosport 3, Eurosport 4
    assert.equal(view.hiddenSecondaryCount, 3);
    assert.equal(view.isAutoExpanded, false);
    assert.deepEqual(
      view.visibleRows.map((r) => r.channel.id),
      ["liga1", "f1", "arena1", "arena2", "tdt1"],
    );

    // Búsqueda revela secundarios plegados automáticamente
    const searched = buildChannelListView({
      channels,
      sourcesForChannel: (id) => sources.filter((s) => s.channelId === id),
      pickPrimarySource: (list) => list[0],
      favoriteChannelIds: new Set(),
      category: "all",
      query: "Eurosport 10",
      activeChannelId: null,
      expandedSecondary: false,
    });
    assert.equal(searched.isAutoExpanded, true);
    assert.equal(searched.hiddenSecondaryCount, 0);
    assert.deepEqual(searched.visibleRows.map((r) => r.channel.id), ["multi10"]);

    // Favoritos muestra incluso un canal secundario
    const favView = buildChannelListView({
      channels,
      sourcesForChannel: (id) => sources.filter((s) => s.channelId === id),
      pickPrimarySource: (list) => list[0],
      favoriteChannelIds: new Set(["multi4"]),
      category: "favorites",
      query: "",
      activeChannelId: null,
      expandedSecondary: false,
    });
    assert.equal(favView.hiddenSecondaryCount, 0);
    assert.deepEqual(favView.visibleRows.map((r) => r.channel.id), ["multi4"]);

    // Canal activo secundario fuerza expansión
    const activeSecondary = buildChannelListView({
      channels,
      sourcesForChannel: (id) => sources.filter((s) => s.channelId === id),
      pickPrimarySource: (list) => list[0],
      favoriteChannelIds: new Set(),
      category: "all",
      query: "",
      activeChannelId: "multi4",
      expandedSecondary: false,
    });
    assert.equal(activeSecondary.isAutoExpanded, true);
    assert.equal(activeSecondary.hiddenSecondaryCount, 0);
    assert.ok(activeSecondary.visibleRows.some((r) => r.channel.id === "multi4"));

    // matchChannelsForEvent sobre catálogo completo sigue encontrando el canal plegado Eurosport 4
    const ev: AgendaEvent = {
      id: "ev-1",
      sport: "other",
      competition: "Euroliga",
      title: "Equipo Norte - Equipo Sur",
      home: null,
      away: null,
      startsAt: "2026-12-30T19:30:00Z",
      timeKnown: true,
      durationEstMin: null,
      broadcasters: ["Eurosport 4"],
      source: "manual",
      confidence: "confirmed",
    };
    const matched = matchChannelsForEvent(ev, channels);
    assert.deepEqual(matched.map((c) => c.id), ["multi4"]);

    // Multi-categoría sin duplicados en Todos y subcategorías discretas
    const multiEntries = [
      makeFixtureChannel("champ", "Liga De Campeones", "LIGA DE CAMPEONES"),
      makeFixtureChannel("footother", "Estadio Fútbol", "FUTBOL"),
      makeFixtureChannel("tenis", "Pista Tenis", "TENIS"),
      makeFixtureChannel("deporte", "Arena Deportes", "DEPORTES"),
      makeFixtureChannel("nbatv", "NBA TV", "BALONCESTO"),
      makeFixtureChannel("usa1", "Red Norte 1", "USA"),
    ];
    const multiChannels = multiEntries.map((e) => e.channel);
    const multiSources = multiEntries.map((e) => e.source);

    const allMulti = buildChannelListView({
      channels: multiChannels,
      sourcesForChannel: (id) => multiSources.filter((s) => s.channelId === id),
      pickPrimarySource: (list) => list[0],
      favoriteChannelIds: new Set(),
      category: "all",
      query: "",
      activeChannelId: null,
      expandedSecondary: false,
    });
    assert.equal(allMulti.visibleRows.length, multiChannels.length);
    assert.equal(allMulti.subcategoryOptions.length, 0);

    // Subcategorías discretas en Fútbol (Champions + Otros)
    const footballView = buildChannelListView({
      channels: multiChannels,
      sourcesForChannel: (id) => multiSources.filter((s) => s.channelId === id),
      pickPrimarySource: (list) => list[0],
      favoriteChannelIds: new Set(),
      category: "football",
      query: "",
      activeChannelId: null,
      expandedSecondary: false,
    });
    assert.deepEqual(
      footballView.subcategoryOptions.map((o) => o.key),
      ["champions", "other"],
    );

    const footballChampSub = buildChannelListView({
      channels: multiChannels,
      sourcesForChannel: (id) => multiSources.filter((s) => s.channelId === id),
      pickPrimarySource: (list) => list[0],
      favoriteChannelIds: new Set(),
      category: "football",
      subcategory: "champions",
      query: "",
      activeChannelId: null,
      expandedSecondary: false,
    });
    assert.deepEqual(footballChampSub.visibleRows.map((r) => r.channel.id), ["champ"]);

    // Subcategorías discretas en Multideporte (Tenis y Golf + Otros)
    const multisportView = buildChannelListView({
      channels: multiChannels,
      sourcesForChannel: (id) => multiSources.filter((s) => s.channelId === id),
      pickPrimarySource: (list) => list[0],
      favoriteChannelIds: new Set(),
      category: "multisport",
      query: "",
      activeChannelId: null,
      expandedSecondary: false,
    });
    assert.deepEqual(
      multisportView.subcategoryOptions.map((o) => o.key),
      ["tennis-golf", "other"],
    );

    // NBA TV aparece tanto en Baloncesto como en USA / Int.
    const usaView = buildChannelListView({
      channels: multiChannels,
      sourcesForChannel: (id) => multiSources.filter((s) => s.channelId === id),
      pickPrimarySource: (list) => list[0],
      favoriteChannelIds: new Set(),
      category: "usa",
      query: "",
      activeChannelId: null,
      expandedSecondary: false,
    });
    assert.ok(usaView.visibleRows.some((r) => r.channel.id === "nbatv"));
    assert.ok(usaView.visibleRows.some((r) => r.channel.id === "usa1"));
  });

  it("mantiene la numeración estable de cada canal al filtrar por categoría, favoritos o buscar", () => {
    const entries = [
      makeFixtureChannel("liga1", "Estadio Liga", "LIGA", { order: 1 }),
      makeFixtureChannel("f1", "Circuito F1", "MOTOR", { order: 2 }),
      makeFixtureChannel("arena1", "Arena Deportes", "DEPORTES", { order: 3 }),
      makeFixtureChannel("tdt1", "La 1", "TDT", { order: 4 }),
      makeFixtureChannel("multi3", "Eurosport 3", "EUROSPORT", { order: 5 }),
    ];
    const channels = entries.map((e) => e.channel);
    const sources = entries.map((e) => e.source);

    const allExpanded = buildChannelListView({
      channels,
      sourcesForChannel: (id) => sources.filter((s) => s.channelId === id),
      pickPrimarySource: (list) => list[0],
      favoriteChannelIds: new Set(["tdt1"]),
      category: "all",
      query: "",
      activeChannelId: null,
      expandedSecondary: true,
    });
    const numbersById = new Map(allExpanded.visibleRows.map((r) => [r.channel.id, r.channelNumber]));
    assert.deepEqual(
      allExpanded.visibleRows.map((r) => r.channelNumber),
      [1, 2, 3, 4, 5],
    );

    const tdtOnly = buildChannelListView({
      channels,
      sourcesForChannel: (id) => sources.filter((s) => s.channelId === id),
      pickPrimarySource: (list) => list[0],
      favoriteChannelIds: new Set(["tdt1"]),
      category: "tdt",
      query: "",
      activeChannelId: null,
      expandedSecondary: false,
    });
    assert.equal(tdtOnly.visibleRows.length, 1);
    assert.equal(tdtOnly.visibleRows[0]?.channelNumber, numbersById.get("tdt1"));
    assert.notEqual(tdtOnly.visibleRows[0]?.channelNumber, 1);

    const searched = buildChannelListView({
      channels,
      sourcesForChannel: (id) => sources.filter((s) => s.channelId === id),
      pickPrimarySource: (list) => list[0],
      favoriteChannelIds: new Set(["tdt1"]),
      category: "all",
      query: "Eurosport 3",
      activeChannelId: null,
      expandedSecondary: false,
    });
    assert.equal(searched.visibleRows.length, 1);
    assert.equal(searched.visibleRows[0]?.channelNumber, numbersById.get("multi3"));

    const favOnly = buildChannelListView({
      channels,
      sourcesForChannel: (id) => sources.filter((s) => s.channelId === id),
      pickPrimarySource: (list) => list[0],
      favoriteChannelIds: new Set(["tdt1"]),
      category: "favorites",
      query: "",
      activeChannelId: null,
      expandedSecondary: false,
    });
    assert.equal(favOnly.visibleRows[0]?.channelNumber, numbersById.get("tdt1"));
  });
});
