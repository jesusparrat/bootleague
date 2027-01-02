import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  addChannel,
  addEvent,
  addSource,
  CatalogError,
  channelKey,
  detectQuality,
  emptyCatalog,
  formatMadrid,
  groupCounts,
  importM3u,
  madridParts,
  matchChannelsForEvent,
  matchesQuery,
  moveFocus,
  normalizeAceId,
  parseCatalog,
  recordSourceHealth,
  removeChannel,
  removeEvent,
  removeSource,
  reorderSources,
  replaceEventsBySource,
  sortSourcesForPlayback,
  suggestGroup,
  updateChannel,
  updateSource,
} from "../src/index.ts";

const ACE = "0123456789abcdef0123456789abcdef01234567";
const ACE_B = "abcdefabcdefabcdefabcdefabcdefabcdefabcd";
const ACE_C = "1111111111111111111111111111111111111111";

describe("identificador", () => {
  it("acepta hex y el esquema acestream", () => {
    assert.equal(normalizeAceId(ACE.toUpperCase()), ACE);
    assert.equal(normalizeAceId(`acestream://${ACE}`), ACE);
    assert.equal(normalizeAceId("no-es-un-id"), null);
    assert.equal(normalizeAceId(`${ACE}ff`), null);
  });
});

describe("hora de Madrid", () => {
  it("cambia con el horario de invierno y de verano", () => {
    const winter = madridParts(new Date("2026-01-15T18:00:00.000Z"));
    assert.deepEqual({ day: winter.day, hour: winter.hour, minute: winter.minute }, { day: "15", hour: "19", minute: "00" });
    const summer = madridParts(new Date("2026-07-15T18:00:00.000Z"));
    assert.deepEqual({ day: summer.day, hour: summer.hour, minute: summer.minute }, { day: "15", hour: "20", minute: "00" });
  });

  it("cruza la medianoche sin inventar la hora que falta", () => {
    const late = madridParts(new Date("2026-01-15T23:30:00.000Z"));
    assert.equal(late.day, "16");
    assert.equal(late.hour, "00");
    assert.equal(formatMadrid({ startsAt: "2026-11-18", timeKnown: false }).includes("00:00"), false);
    assert.match(formatMadrid({ startsAt: "2026-11-18", timeKnown: false }), /hora por confirmar/);
  });
});

describe("canales", () => {
  it("agrupa por nombre limpio y sugiere el grupo", () => {
    assert.equal(channelKey("Canal Demo FHD"), channelKey("Canal Demo HD"));
    assert.equal(suggestGroup("Partido NFL del domingo", ""), "Fútbol americano");
    assert.equal(suggestGroup("Cualquier cosa", "Mi grupo"), "Mi grupo");
    assert.equal(detectQuality("Señal FHD"), "FHD");
    assert.equal(detectQuality("Señal HD"), "HD");
  });

  it("importa solo acestream y conserva un evento", () => {
    const list = [
      "#EXTM3U",
      `#EXTINF:-1 tvg-id="Demo FHD" group-title="Fútbol",Canal Demo FHD`,
      `acestream://${ACE}`,
      `#EXTINF:-1 group-title="Fútbol",Canal Demo HD`,
      `acestream://${ACE_B}`,
      "#EXTINF:-1,Otra",
      "http://example.com/stream.m3u8",
    ].join("\n");
    const withEvent = {
      ...emptyCatalog(),
      events: [{
        id: "11111111-1111-4111-8111-111111111111",
        sport: "nfl" as const,
        competition: "NFL",
        title: "Partido",
        home: null,
        away: null,
        startsAt: "2026-11-18",
        timeKnown: false,
        durationEstMin: null,
        broadcasters: [],
        source: "manual",
        confidence: "tentative" as const,
      }],
    };
    const imported = importM3u(withEvent, list);
    assert.equal(imported.addedChannels, 1);
    assert.equal(imported.addedSources, 2);
    assert.equal(imported.skipped, 1);
    assert.equal(imported.catalog.events.length, 1);
    assert.equal(imported.catalog.channels[0]?.group, "Fútbol");
    const again = importM3u(imported.catalog, list);
    assert.equal(again.addedSources, 0);
    assert.equal(again.catalog.sources.length, 2);
    const removed = removeChannel(again.catalog, again.catalog.channels[0]?.id ?? "");
    assert.equal(removed.channels.length, 0);
    assert.equal(removed.events.length, 1);
    assert.equal(parseCatalog(removed).events[0]?.timeKnown, false);
  });

  it("busca sin acentos y cuenta grupos", () => {
    const added = addChannel(emptyCatalog(), { name: "Fórmula 1", acestreamId: ACE, group: "Fórmula 1" });
    assert.equal(matchesQuery(added.channel, "formula"), true);
    assert.deepEqual(groupCounts(added.catalog.channels), [{ name: "Fórmula 1", count: 1 }]);
  });

  it("unifica grupos duplicados por mayúsculas y acentos prefiriendo etiqueta no todo mayúsculas", () => {
    const counts = groupCounts([
      { group: "DEPORTES" },
      { group: "DEPORTES" },
      { group: "Deportes" },
      { group: "Fútbol" },
      { group: "Fútbol" },
      { group: "Futbol" },
      { group: "FUTBOL" },
    ]);
    assert.deepEqual(counts, [
      { name: "Deportes", count: 3 },
      { name: "Fútbol", count: 4 },
    ]);
  });
});

describe("mando", () => {
  it("baja por la lista y salta al vídeo con la derecha", () => {
    const counts = { groups: 2, channels: 2 };
    let slot = moveFocus({ zone: "search" }, "ArrowDown", counts);
    assert.deepEqual(slot, { zone: "group", index: 0 });
    slot = moveFocus(slot, "ArrowDown", counts);
    slot = moveFocus(slot, "ArrowDown", counts);
    assert.deepEqual(slot, { zone: "channel", index: 0 });
    slot = moveFocus(slot, "ArrowRight", counts);
    assert.deepEqual(slot, { zone: "stage" });
    slot = moveFocus(slot, "ArrowLeft", counts);
    assert.deepEqual(slot, { zone: "channel", index: 0 });
    assert.deepEqual(moveFocus(slot, "Home", counts), { zone: "search" });
  });
});

describe("mutaciones de canales, fuentes y salud", () => {
  it("actualiza canal, añade/edita/reordena fuentes y bloquea borrar la última con last_source", () => {
    const first = addChannel(emptyCatalog(), {
      name: "Circuito F1",
      group: "Fórmula 1",
      acestreamId: ACE,
      quality: "FHD",
    });
    const updated = updateChannel(first.catalog, first.channel.id, {
      name: "Circuito Fórmula 1",
      broadcaster: "Red Motor",
      sports: ["f1", "motogp", "f1"],
    });
    assert.equal(updated.channel.name, "Circuito Fórmula 1");
    assert.equal(updated.channel.broadcaster, "Red Motor");
    assert.deepEqual(updated.channel.sports, ["f1", "motogp"]);
    assert.equal(updated.channel.aliases.includes("Circuito Fórmula 1"), true);

    assert.throws(
      () => removeSource(updated.catalog, first.source.id),
      (error: unknown) => error instanceof CatalogError && error.code === "last_source",
    );

    const withSecond = addSource(updated.catalog, first.channel.id, {
      acestreamId: ACE_B,
      quality: "HD",
      label: "Respaldo",
    });
    const withThird = addSource(withSecond.catalog, first.channel.id, {
      acestreamId: ACE_C,
      quality: "4K",
    });

    const editedSource = updateSource(withThird.catalog, withThird.source.id, {
      label: "Principal 4K",
      quality: "4K",
    });
    assert.equal(editedSource.source.label, "Principal 4K");

    const reordered = reorderSources(editedSource.catalog, first.channel.id, [
      withThird.source.id,
      first.source.id,
      withSecond.source.id,
    ]);
    const priorities = new Map(reordered.sources.map((s) => [s.id, s.priority]));
    assert.equal(priorities.get(withThird.source.id), 0);
    assert.equal(priorities.get(first.source.id), 1);
    assert.equal(priorities.get(withSecond.source.id), 2);

    assert.throws(
      () => reorderSources(reordered, first.channel.id, [first.source.id]),
      (error: unknown) => error instanceof CatalogError && error.code === "invalid",
    );

    const afterRemove = removeSource(reordered, first.source.id);
    assert.equal(afterRemove.sources.length, 2);
    const compacted = new Map(afterRemove.sources.map((s) => [s.id, s.priority]));
    assert.equal(compacted.get(withThird.source.id), 0);
    assert.equal(compacted.get(withSecond.source.id), 1);
    assert.equal(parseCatalog(afterRemove).sources.length, 2);
  });

  it("registra salud real de fuentes y lanza not_found si el identificador no existe", () => {
    const base = addChannel(emptyCatalog(), { name: "Canal", acestreamId: ACE });
    const failed = recordSourceHealth(base.catalog, base.source.id, false);
    assert.deepEqual(failed.source.health, { checks: 1, ok: 0, lastOkAt: null });

    const stamp = "2026-12-22T18:00:00.000Z";
    const ok = recordSourceHealth(failed.catalog, base.source.id, true, stamp);
    assert.deepEqual(ok.source.health, { checks: 2, ok: 1, lastOkAt: stamp });

    assert.throws(
      () => updateChannel(ok.catalog, "11111111-1111-4111-8111-111111111111", { name: "X" }),
      (error: unknown) => error instanceof CatalogError && error.code === "not_found",
    );
    assert.throws(
      () => recordSourceHealth(ok.catalog, "11111111-1111-4111-8111-111111111111", true),
      (error: unknown) => error instanceof CatalogError && error.code === "not_found",
    );
  });
});

describe("agenda y helpers de reproducción", () => {
  it("añade, sustituye por fuente de forma idempotente y borra eventos sin tocar canales", () => {
    const withChannel = addChannel(emptyCatalog(), { name: "Canal F1", acestreamId: ACE });
    const manual = addEvent(withChannel.catalog, {
      sport: "f1",
      competition: "Fórmula 1",
      title: "Carrera",
      startsAt: "2026-12-22T19:00:00.000Z",
      timeKnown: true,
      broadcasters: ["Circuito F1"],
      source: "manual",
    });

    const batch = [{
      id: "33333333-3333-4333-8333-333333333333",
      sport: "nfl" as const,
      competition: "NFL",
      title: "Chiefs vs Bills",
      home: "Chiefs",
      away: "Bills",
      startsAt: "2026-12-22T21:25:00.000Z",
      timeKnown: true,
      durationEstMin: 180,
      broadcasters: ["Red Arena"],
    }];

    const imported = replaceEventsBySource(manual.catalog, "feed-nfl", batch);
    assert.equal(imported.count, 1);
    assert.equal(imported.catalog.events.length, 2);
    assert.equal(imported.catalog.channels.length, 1);
    assert.equal(imported.catalog.sources.length, 1);

    const importedAgain = replaceEventsBySource(imported.catalog, "feed-nfl", batch);
    assert.equal(importedAgain.catalog.events.length, 2);
    assert.deepEqual(importedAgain.catalog.events, imported.catalog.events);

    const removed = removeEvent(importedAgain.catalog, manual.event.id);
    assert.equal(removed.events.length, 1);
    assert.equal(removed.events[0]?.source, "feed-nfl");
    assert.equal(parseCatalog(removed).events.length, 1);

    assert.throws(
      () => removeEvent(removed, manual.event.id),
      (error: unknown) => error instanceof CatalogError && error.code === "not_found",
    );
  });

  it("sortSourcesForPlayback ordena por priority y relega fuentes fallidas", () => {
    const a = addChannel(emptyCatalog(), { name: "Canal", acestreamId: ACE });
    const b = addSource(a.catalog, a.channel.id, { acestreamId: ACE_B });
    const c = addSource(b.catalog, a.channel.id, { acestreamId: ACE_C });
    const withDeadB = recordSourceHealth(c.catalog, b.source.id, false).catalog;

    const initial = sortSourcesForPlayback(withDeadB.sources);
    assert.deepEqual(
      initial.map((source) => source.id),
      [a.source.id, c.source.id, b.source.id],
    );

    const afterFailA = sortSourcesForPlayback(withDeadB.sources, [a.source.id]);
    assert.deepEqual(
      afterFailA.map((source) => source.id),
      [c.source.id, b.source.id, a.source.id],
    );
  });

  it("matchChannelsForEvent empareja sin acentos por emisoras y deporte", () => {
    const c1 = addChannel(emptyCatalog(), { name: "Red Norte Fútbol HD", acestreamId: ACE, group: "Fútbol" });
    const u1 = updateChannel(c1.catalog, c1.channel.id, { broadcaster: "Red Norte", sports: ["football"] });
    const c2 = addChannel(u1.catalog, { name: "Red Arena 1 FHD", acestreamId: ACE_B, group: "Motor" });
    const u2 = updateChannel(c2.catalog, c2.channel.id, { broadcaster: "Red Arena", sports: ["f1"] });
    const c3 = addChannel(u2.catalog, { name: "Red Arena NFL", acestreamId: ACE_C, group: "NFL" });
    const u3 = updateChannel(c3.catalog, c3.channel.id, { broadcaster: "Red Arena", sports: ["nfl"] });

    const byBroadcaster = matchChannelsForEvent(
      { sport: "nfl", broadcasters: ["red arena"] },
      u3.catalog.channels,
    );
    assert.deepEqual(byBroadcaster.map((ch) => ch.name), ["Red Arena NFL", "Red Arena 1 FHD"]);

    const accentMatch = matchChannelsForEvent(
      { sport: "football", broadcasters: ["Red Norte Futbol"] },
      u3.catalog.channels,
    );
    assert.deepEqual(accentMatch.map((ch) => ch.name), ["Red Norte Fútbol HD"]);

    const sportFallback = matchChannelsForEvent(
      { sport: "f1", broadcasters: [] },
      u3.catalog.channels,
    );
    assert.deepEqual(sportFallback.map((ch) => ch.name), ["Red Arena 1 FHD"]);

    const noMatch = matchChannelsForEvent(
      { sport: "tennis", broadcasters: ["Otra"] },
      u3.catalog.channels,
    );
    assert.deepEqual(noMatch, []);
  });

  it("exige zona explícita cuando timeKnown=true y fecha real de calendario cuando timeKnown=false", () => {
    const baseEvent = {
      id: "44444444-4444-4444-8444-444444444444",
      sport: "football" as const,
      competition: "Liga",
      title: "Partido de validación",
      home: null,
      away: null,
      durationEstMin: null,
      broadcasters: [],
      source: "manual",
      confidence: "confirmed" as const,
    };

    const wrap = (startsAt: string, timeKnown: boolean) => ({
      version: 1,
      channels: [],
      sources: [],
      events: [{ ...baseEvent, startsAt, timeKnown }],
    });

    // Válidos con timeKnown=true (UTC y offset explícito)
    assert.equal(parseCatalog(wrap("2026-12-27T20:00:00Z", true)).events.length, 1);
    assert.equal(parseCatalog(wrap("2026-12-27T21:00:00+01:00", true)).events.length, 1);

    // Rechazos con timeKnown=true (sin zona horaria, fecha sola o fecha imposible)
    for (const invalid of ["2026-12-27T20:00:00", "2026-12-27", "2026-02-30T20:00:00Z"]) {
      assert.throws(() => parseCatalog(wrap(invalid, true)), CatalogError);
      assert.throws(
        () => addEvent(emptyCatalog(), { ...baseEvent, startsAt: invalid, timeKnown: true }),
        CatalogError,
      );
    }

    // Válidos con timeKnown=false (incluyendo año bisiesto)
    assert.equal(parseCatalog(wrap("2026-12-27", false)).events.length, 1);
    assert.equal(parseCatalog(wrap("2024-02-29", false)).events.length, 1);

    // Rechazos con timeKnown=false (fechas imposibles de calendario o con hora)
    for (const invalid of ["2026-99-99", "2026-02-30", "2026-02-29", "2026-04-31", "2026-12-27T20:00:00Z"]) {
      assert.throws(() => parseCatalog(wrap(invalid, false)), CatalogError);
      assert.throws(
        () => addEvent(emptyCatalog(), { ...baseEvent, startsAt: invalid, timeKnown: false }),
        CatalogError,
      );
    }
  });
});
