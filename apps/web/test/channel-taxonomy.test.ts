import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { matchChannelsForEvent, type AgendaEvent, type Channel, type Source } from "@bootleague/domain";
import {
  buildChannelListView,
  classifyChannel,
  detectSecondaryDial,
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

describe("channel-taxonomy (clasificación pura, whitelist TDT, prioridad y diales secundarios)", () => {
  it("clasifica categorías CTO, separa Eurosport y USA/Int., saca M+ #Vamos/M+ Golf/Movistar + de TDT y soporta multi-categoría", () => {
    const cases: Array<[Channel, string, string[]]> = [
      [makeFixtureChannel("c1", "M+ LaLigaTV", "LIGA").channel, "football", ["football"]],
      [makeFixtureChannel("c2", "M+ Liga De Campeones", "LIGA DE CAMPEONES").channel, "football", ["football"]],
      [makeFixtureChannel("c3", "DAZN 1", "DAZN").channel, "football", ["football", "multisport"]],
      [makeFixtureChannel("c4", "DAZN 2", "DAZN").channel, "football", ["football", "multisport"]],
      [makeFixtureChannel("c5", "DAZN F1", "DAZN").channel, "motor", ["motor"]],
      [makeFixtureChannel("c6", "DAZN MotoGP", "MOTOR").channel, "motor", ["motor"]],
      [makeFixtureChannel("c7", "M+ Baloncesto", "BALONCESTO").channel, "basketball", ["basketball"]],
      [makeFixtureChannel("c8", "NBA TV", "BALONCESTO").channel, "basketball", ["basketball", "usa"]],
      [makeFixtureChannel("c8b", "NBA ESPN", "BALONCESTO").channel, "basketball", ["basketball", "usa"]],
      [makeFixtureChannel("c9", "Eurosport 1", "Eurosport").channel, "eurosport", ["eurosport"]],
      [makeFixtureChannel("c10", "Eurosport 4K", "Eurosport").channel, "eurosport", ["eurosport"]],
      [makeFixtureChannel("c11", "Tennis Channel", "TENIS").channel, "multisport", ["multisport"]],
      [makeFixtureChannel("c12", "M+ #Vamos", "TDT", { section: "tdt" }).channel, "multisport", ["multisport"]],
      [makeFixtureChannel("c13", "M+ Golf", "TDT", { section: "tdt" }).channel, "multisport", ["multisport"]],
      [makeFixtureChannel("c14", "Movistar +", "TDT", { section: "tdt" }).channel, "multisport", ["multisport"]],
      [makeFixtureChannel("c14b", "ESPN 1", "USA").channel, "usa", ["usa"]],
      [makeFixtureChannel("c14c", "Fox Sports 1", "USA").channel, "usa", ["usa"]],
      [makeFixtureChannel("c14d", "Sport TV 2", "DEPORTES").channel, "usa", ["usa"]],
      [makeFixtureChannel("c15", "La 1", "TDT", { section: "tdt" }).channel, "tdt", ["tdt"]],
      [makeFixtureChannel("c16", "Teledeporte", "TDT", { section: "tdt" }).channel, "tdt", ["tdt"]],
      [makeFixtureChannel("c17", "Telecinco", "TDT", { section: "tdt" }).channel, "tdt", ["tdt"]],
      [makeFixtureChannel("c18", "Disney Junior", "MOVISTAR").channel, "other", ["other"]],
    ];

    for (const [ch, expectedCategory, expectedCategories] of cases) {
      const cls = classifyChannel(ch);
      assert.equal(cls.category, expectedCategory, `Categoría primaria inesperada para ${ch.name}`);
      assert.deepEqual(cls.categories, expectedCategories, `Multi-categorías inesperadas para ${ch.name}`);
    }
  });

  it("limita TDT_ALLOWLIST exclusivamente a los 7 canales del inventario y rechaza cadenas ajenas y marcas de pago", () => {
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

    // Los 7 canales TDT autorizados y sus variantes de espaciado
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

    // Cadenas fuera del inventario de 86 canales NO entran automáticamente en TDT
    for (const name of [
      "La 2",
      "TDP",
      "Antena 3",
      "Cuatro",
      "La Sexta",
      "Neox",
      "Nova",
      "Atreseries",
      "FDF",
      "Energy",
      "Divinity",
      "Be Mad",
      "Boing",
      "Clan",
      "24h",
      "DMAX",
      "DKiss",
      "Ten",
      "Trece",
      "Gol Play",
      "Telemadrid",
      "TV3",
      "Canal Sur",
      "ETB 1",
      "TVG",
    ]) {
      const ch = makeFixtureChannel(`tdt-no-${name}`, name, "TDT", { section: "tdt" }).channel;
      assert.notEqual(classifyChannel(ch).category, "tdt", `${name} NO debe entrar en TDT sin figurar en el inventario`);
    }

    // Marcas de suscripción nunca clasifican como TDT aunque vengan etiquetadas como grupo/section TDT
    for (const name of [
      "M+ #Vamos",
      "M+ Vamos 2",
      "M+ Vamos 3",
      "M+ Golf",
      "M+ Golf 2",
      "Movistar +",
    ]) {
      const ch = makeFixtureChannel(`tdt-pay-${name}`, name, "TDT", { section: "tdt" }).channel;
      assert.equal(classifyChannel(ch).category, "multisport", `${name} debe ir a Multideporte y nunca a TDT`);
    }
  });

  it("detecta diales secundarios por familia explícita, mantiene DAZN 1-2 principales y fail-open en desconocidos o 4K", () => {
    // Secundarios positivos
    for (const name of [
      "LaLiga Hypermotion M2",
      "LaLiga Hypermotion 3",
      "LaLiga Hypermotion 10",
      "M+ LaLigaTV 3",
      "M+ LaLiga 4",
      "M+ LaLiga 5",
      "DAZN LaLiga 3",
      "M+ Liga De Campeones 4",
      "M+ Liga De Campeones 6",
      "M+ Deportes 3",
      "M+ Deportes 8",
      "M+ Vamos 2",
      "M+ Golf 2",
      "Eurosport 3",
    ]) {
      assert.equal(detectSecondaryDial(name).isSecondary, true, `${name} debe ser secundario`);
    }

    // Principales y fail-open (NO plegar)
    for (const name of [
      "M+ LaLigaTV",
      "M+ LaLigaTV 2",
      "DAZN LaLiga",
      "DAZN LaLiga 2",
      "LaLiga Hypermotion",
      "M+ Liga De Campeones",
      "M+ Liga De Campeones 2",
      "M+ Liga De Campeones 3",
      "DAZN 1",
      "DAZN 2",
      "M+ Deportes",
      "M+ Deportes 2",
      "Eurosport 1",
      "Eurosport 2",
      "Eurosport 4K",
      "DAZN F1 4K",
      "Canal Local 2",
      "Canal Deportivo 7",
    ]) {
      assert.equal(detectSecondaryDial(name).isSecondary, false, `${name} NO debe ser secundario`);
    }
  });

  it("ordena principales primero, coloca Eurosport 1 y 2 antes que 4K, pliega secundarios con N exacto y nunca muta el catálogo", () => {
    const entries = [
      makeFixtureChannel("hyp10", "LaLiga Hypermotion 10", "LIGA"),
      makeFixtureChannel("hypm2", "LaLiga Hypermotion M2", "LIGA"),
      makeFixtureChannel("mliga", "M+ LaLigaTV", "LIGA"),
      makeFixtureChannel("dazn2", "DAZN 2", "DAZN"),
      makeFixtureChannel("dazn1", "DAZN 1", "DAZN"),
      makeFixtureChannel("eu4k", "Eurosport 4K", "Eurosport"),
      makeFixtureChannel("eu2", "Eurosport 2", "Eurosport"),
      makeFixtureChannel("eu1", "Eurosport 1", "Eurosport"),
      makeFixtureChannel("mdep4", "M+ Deportes 4", "DEPORTES"),
      makeFixtureChannel("f1", "DAZN F1", "DAZN"),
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

    // 3 secundarios plegados: Hypermotion 10, Hypermotion M2, M+ Deportes 4
    assert.equal(view.hiddenSecondaryCount, 3);
    assert.equal(view.isAutoExpanded, false);
    assert.deepEqual(
      view.visibleRows.map((r) => r.channel.id),
      ["mliga", "dazn1", "dazn2", "f1", "eu1", "eu2", "eu4k"],
    );

    // Eurosport 1 y 2 estrictamente antes que Eurosport 4K
    const visibleIds = view.visibleRows.map((r) => r.channel.id);
    assert.ok(visibleIds.indexOf("eu1") < visibleIds.indexOf("eu4k"));
    assert.ok(visibleIds.indexOf("eu2") < visibleIds.indexOf("eu4k"));

    // Búsqueda revela diales plegados automáticamente
    const searched = buildChannelListView({
      channels,
      sourcesForChannel: (id) => sources.filter((s) => s.channelId === id),
      pickPrimarySource: (list) => list[0],
      favoriteChannelIds: new Set(),
      category: "all",
      query: "Hypermotion 10",
      activeChannelId: null,
      expandedSecondary: false,
    });
    assert.equal(searched.isAutoExpanded, true);
    assert.equal(searched.hiddenSecondaryCount, 0);
    assert.deepEqual(searched.visibleRows.map((r) => r.channel.id), ["hyp10"]);

    // Favoritos muestra incluso un dial secundario
    const favView = buildChannelListView({
      channels,
      sourcesForChannel: (id) => sources.filter((s) => s.channelId === id),
      pickPrimarySource: (list) => list[0],
      favoriteChannelIds: new Set(["mdep4"]),
      category: "favorites",
      query: "",
      activeChannelId: null,
      expandedSecondary: false,
    });
    assert.equal(favView.hiddenSecondaryCount, 0);
    assert.deepEqual(favView.visibleRows.map((r) => r.channel.id), ["mdep4"]);

    // Canal activo secundario fuerza expansión
    const activeSecondary = buildChannelListView({
      channels,
      sourcesForChannel: (id) => sources.filter((s) => s.channelId === id),
      pickPrimarySource: (list) => list[0],
      favoriteChannelIds: new Set(),
      category: "all",
      query: "",
      activeChannelId: "mdep4",
      expandedSecondary: false,
    });
    assert.equal(activeSecondary.isAutoExpanded, true);
    assert.equal(activeSecondary.hiddenSecondaryCount, 0);
    assert.ok(activeSecondary.visibleRows.some((r) => r.channel.id === "mdep4"));

    // matchChannelsForEvent sobre catálogo completo sigue encontrando el dial plegado M+ Deportes 4
    const ev: AgendaEvent = {
      id: "ev-1",
      sport: "other",
      competition: "Euroliga",
      title: "Virtus - Milán",
      home: null,
      away: null,
      startsAt: "2026-12-30T19:30:00Z",
      timeKnown: true,
      durationEstMin: null,
      broadcasters: ["M+ Deportes 4"],
      source: "manual",
      confidence: "confirmed",
    };
    const matched = matchChannelsForEvent(ev, channels);
    assert.deepEqual(matched.map((c) => c.id), ["mdep4"]);

    // Multi-categoría sin duplicados en Todos y subcategorías discretas en Fútbol y Multideporte
    const multiEntries = [
      makeFixtureChannel("laliga", "M+ LaLigaTV", "LIGA"),
      makeFixtureChannel("champ", "M+ Liga De Campeones", "LIGA DE CAMPEONES"),
      makeFixtureChannel("dazn1", "DAZN 1", "DAZN"),
      makeFixtureChannel("vamos", "M+ #Vamos", "TDT"),
      makeFixtureChannel("golf", "M+ Golf", "TDT"),
      makeFixtureChannel("nbaespn", "NBA ESPN", "BALONCESTO"),
      makeFixtureChannel("espn1", "ESPN 1", "USA"),
      makeFixtureChannel("sporttv", "Sport TV 2", "DEPORTES"),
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
    // Cero duplicados en Todos
    assert.equal(allMulti.visibleRows.length, multiChannels.length);
    assert.equal(allMulti.subcategoryOptions.length, 0);

    // DAZN 1 aparece tanto en Fútbol como en Multideporte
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
    assert.ok(footballView.visibleRows.some((r) => r.channel.id === "dazn1"));
    assert.deepEqual(
      footballView.subcategoryOptions.map((o) => o.key),
      ["laliga", "champions", "dazn"],
    );

    const footballDaznSub = buildChannelListView({
      channels: multiChannels,
      sourcesForChannel: (id) => multiSources.filter((s) => s.channelId === id),
      pickPrimarySource: (list) => list[0],
      favoriteChannelIds: new Set(),
      category: "football",
      subcategory: "dazn",
      query: "",
      activeChannelId: null,
      expandedSecondary: false,
    });
    assert.deepEqual(footballDaznSub.visibleRows.map((r) => r.channel.id), ["dazn1"]);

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
    assert.ok(multisportView.visibleRows.some((r) => r.channel.id === "dazn1"));
    assert.ok(multisportView.visibleRows.some((r) => r.channel.id === "vamos"));
    assert.deepEqual(
      multisportView.subcategoryOptions.map((o) => o.key),
      ["movistar", "dazn", "tennis-golf"],
    );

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
    assert.ok(usaView.visibleRows.some((r) => r.channel.id === "nbaespn"));
    assert.ok(usaView.visibleRows.some((r) => r.channel.id === "espn1"));
    assert.ok(usaView.visibleRows.some((r) => r.channel.id === "sporttv"));

    // Agrupación consecutiva estricta por marca en Multideporte incluso si DAZN 1 es favorito:
    // Movistar junto -> DAZN 1-4 seguidos -> Tenis y Golf juntos (nunca intercalados).
    const brandOrderEntries = [
      makeFixtureChannel("dazn4", "DAZN 4", "DAZN"),
      makeFixtureChannel("tennis", "Tennis Channel", "TENIS"),
      makeFixtureChannel("mdep2", "M+ Deportes 2", "DEPORTES"),
      makeFixtureChannel("dazn1", "DAZN 1", "DAZN"),
      makeFixtureChannel("golf", "M+ Golf", "DEPORTES"),
      makeFixtureChannel("mplus", "Movistar +", "DEPORTES"),
      makeFixtureChannel("dazn3", "DAZN 3", "DAZN"),
      makeFixtureChannel("vamos", "M+ #Vamos", "DEPORTES"),
      makeFixtureChannel("skytennis", "Sky Sport Tennis", "TENIS"),
      makeFixtureChannel("mdep1", "M+ Deportes", "DEPORTES"),
      makeFixtureChannel("dazn2", "DAZN 2", "DAZN"),
    ];
    const brandView = buildChannelListView({
      channels: brandOrderEntries.map((e) => e.channel),
      sourcesForChannel: (id) => brandOrderEntries.filter((e) => e.channel.id === id).map((e) => e.source),
      pickPrimarySource: (list) => list[0],
      favoriteChannelIds: new Set(["dazn1"]),
      category: "multisport",
      query: "",
      activeChannelId: null,
      expandedSecondary: false,
    });
    assert.deepEqual(
      brandView.visibleRows.map((r) => r.channel.id),
      ["mplus", "vamos", "mdep1", "mdep2", "dazn1", "dazn2", "dazn3", "dazn4", "tennis", "skytennis", "golf"],
    );
  });
});
