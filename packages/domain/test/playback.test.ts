import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  FAILED_IN_SESSION_RANK,
  parseIsoTimestampMs,
  sortSourcesForPlayback,
  sourceHealthTier,
  TIER_RANK,
  type Source,
} from "../src/index.ts";

function makeSource(
  id: string,
  priority: number,
  ok: number,
  checks: number,
  lastOkAt: string | null = null,
  extra: Partial<Source> = {},
): Source {
  return {
    id,
    channelId: "ch-1",
    acestreamId: `sintetico-${id}`,
    quality: "FHD",
    label: `Origen ${id}`,
    priority,
    health: { ok, checks, lastOkAt },
    ...extra,
  };
}

describe("sourceHealthTier y TIER_RANK", () => {
  it("expone la especificación común de rangos", () => {
    assert.deepEqual(TIER_RANK, {
      reliable: 0,
      untested: 1,
      flaky: 2,
      failing: 3,
    });
    assert.equal(FAILED_IN_SESSION_RANK, 4);
  });

  it("clasifica los cuatro niveles según ratio y checks", () => {
    assert.equal(sourceHealthTier(makeSource("a", 0, 0, 0)), "untested");
    assert.equal(sourceHealthTier(makeSource("b", 0, 1, 2, "2026-12-23T10:00:00.000Z")), "reliable");
    assert.equal(sourceHealthTier(makeSource("c", 0, 3, 4, "2026-12-23T10:00:00.000Z")), "reliable");
    assert.equal(sourceHealthTier(makeSource("d", 0, 1, 3, "2026-12-23T10:00:00.000Z")), "flaky");
    assert.equal(sourceHealthTier(makeSource("e", 0, 0, 2, null)), "failing");
  });
});

describe("parseIsoTimestampMs", () => {
  it("acepta instantes ISO-8601 con zona y rechaza nulos o fechas inválidas", () => {
    assert.equal(parseIsoTimestampMs(null), null);
    assert.equal(parseIsoTimestampMs(undefined), null);
    assert.equal(parseIsoTimestampMs(""), null);
    assert.equal(parseIsoTimestampMs("   "), null);
    assert.equal(parseIsoTimestampMs("fecha-rota"), null);
    assert.equal(parseIsoTimestampMs("2026-12-23"), null);
    assert.equal(parseIsoTimestampMs("2026-12-23T12:00:00"), null);
    assert.equal(parseIsoTimestampMs("2026-02-30T10:00:00Z"), null);
    assert.equal(parseIsoTimestampMs("2026-02-29T10:00:00Z"), null);

    const expected = Date.UTC(2026, 11, 23, 12, 0, 0, 500);
    assert.equal(parseIsoTimestampMs("2026-12-23T12:00:00.5Z"), expected);
    assert.equal(parseIsoTimestampMs(" 2026-12-23t14:00:00.500+02:00 "), expected);
    assert.equal(parseIsoTimestampMs("2026-12-23T12:00:00.500999z"), expected);
    assert.equal(parseIsoTimestampMs("2024-02-29T00:00:00Z"), Date.UTC(2024, 1, 29, 0, 0, 0, 0));
  });
});

describe("sortSourcesForPlayback", () => {
  it("ordena los 5 niveles de forma determinista", () => {
    const failing = makeSource("failing", 0, 0, 2, null);
    const flaky = makeSource("flaky", 0, 1, 4, "2026-12-23T09:00:00.000Z");
    const untested = makeSource("untested", 0, 0, 0, null);
    const reliable = makeSource("reliable", 10, 1, 2, "2026-12-23T08:00:00.000Z");
    const failedNow = makeSource("failed-now", 0, 5, 5, "2026-12-23T12:00:00.000Z");

    const sorted = sortSourcesForPlayback(
      [failedNow, failing, flaky, untested, reliable],
      ["failed-now"],
    );

    assert.deepEqual(
      sorted.map((s) => s.id),
      ["reliable", "untested", "flaky", "failing", "failed-now"],
    );
  });

  it("desempata fiables por lastOkAt DESC (null al final), ratio DESC, priority ASC e id ASC", () => {
    const newest = makeSource("s-newest", 9, 1, 2, "2026-12-23T12:00:00.000Z");
    const highRatio = makeSource("s-ratio", 5, 4, 4, "2026-12-23T10:00:00.000Z");
    const prioB = makeSource("s-b", 1, 2, 4, "2026-12-23T10:00:00.000Z");
    const prioA2 = makeSource("s-a2", 0, 2, 4, "2026-12-23T10:00:00.000Z");
    const prioA1 = makeSource("s-a1", 0, 2, 4, "2026-12-23T10:00:00.000Z");
    const nullDate = makeSource("s-null", 0, 5, 5, null);

    const sorted = sortSourcesForPlayback([
      nullDate,
      prioB,
      prioA2,
      highRatio,
      prioA1,
      newest,
    ]);

    assert.deepEqual(
      sorted.map((s) => s.id),
      ["s-newest", "s-ratio", "s-a1", "s-a2", "s-b", "s-null"],
    );
  });

  it("trata fechas inválidas igual que nulos y ordena offsets equivalentes por ratio, priority e id lexicográfico", () => {
    const validUtc = makeSource("s-utc", 2, 2, 4, "2026-12-23T12:00:00Z");
    const validOffsetHigherRatio = makeSource("s-off", 9, 3, 4, "2026-12-23T14:00:00+02:00");
    const invalidRollover = makeSource("s-inv-b", 0, 5, 5, "2026-02-30T10:00:00Z");
    const invalidGarbage = makeSource("s-inv-a", 0, 5, 5, "no-es-fecha");
    const nullDate = makeSource("s-null", 1, 5, 5, null);

    const sorted = sortSourcesForPlayback([
      nullDate,
      invalidRollover,
      validUtc,
      invalidGarbage,
      validOffsetHigherRatio,
    ]);

    assert.deepEqual(
      sorted.map((s) => s.id),
      ["s-off", "s-utc", "s-inv-a", "s-inv-b", "s-null"],
    );
  });

  it("desempata id de forma lexicográfica estricta (independiente del locale)", () => {
    const sorted = sortSourcesForPlayback([
      makeSource("a-id", 1, 0, 0),
      makeSource("B-id", 1, 0, 0),
      makeSource("A-id", 1, 0, 0),
    ]);

    assert.deepEqual(
      sorted.map((s) => s.id),
      ["A-id", "B-id", "a-id"],
    );
  });

  it("mantiene la distinción entre fuentes HLS directas y fuentes AceStream al ordenar", () => {
    const hlsReliable = makeSource("hls-ok", 5, 3, 4, "2026-12-23T12:00:00Z", {
      kind: "hls",
      acestreamId: "",
      hlsUrl: "https://stream.ejemplo.test/directo.m3u8",
    });
    const aceUntested = makeSource("ace-new", 0, 0, 0, null, {
      kind: "acestream",
    });
    const hlsFailing = makeSource("hls-bad", 0, 0, 3, null, {
      kind: "hls",
      acestreamId: "",
      hlsUrl: "https://stream.ejemplo.test/respaldo.m3u8",
    });

    const sorted = sortSourcesForPlayback([hlsFailing, aceUntested, hlsReliable]);
    assert.deepEqual(
      sorted.map((s) => s.id),
      ["hls-ok", "ace-new", "hls-bad"],
    );
    assert.equal(sorted[0]?.kind, "hls");
    assert.equal(sorted[0]?.acestreamId, "");
    assert.equal(sorted[1]?.kind, "acestream");
  });

  it("desempata sin probar por priority ASC e id ASC", () => {
    const sorted = sortSourcesForPlayback([
      makeSource("u-2", 2, 0, 0),
      makeSource("u-b", 1, 0, 0),
      makeSource("u-a", 1, 0, 0),
    ]);

    assert.deepEqual(
      sorted.map((s) => s.id),
      ["u-a", "u-b", "u-2"],
    );
  });

  it("desempata dudosas por lastOkAt DESC (null al final), ratio DESC, priority ASC e id ASC", () => {
    const newest = makeSource("d-new", 9, 1, 5, "2026-12-23T11:00:00.000Z");
    const betterRatio = makeSource("d-ratio", 5, 2, 5, "2026-12-23T09:00:00.000Z");
    const prioB = makeSource("d-b", 2, 1, 3, "2026-12-23T09:00:00.000Z");
    const prioA = makeSource("d-a", 1, 1, 3, "2026-12-23T09:00:00.000Z");
    const nullDate = makeSource("d-null", 0, 1, 3, null);

    const sorted = sortSourcesForPlayback([
      nullDate,
      prioB,
      betterRatio,
      prioA,
      newest,
    ]);

    assert.deepEqual(
      sorted.map((s) => s.id),
      ["d-new", "d-ratio", "d-a", "d-b", "d-null"],
    );
  });

  it("desempata fuentes que suelen fallar por checks ASC, priority ASC e id ASC", () => {
    const manyFails = makeSource("f-many", 0, 0, 5);
    const fewPrio2 = makeSource("f-p2", 2, 0, 1);
    const fewB = makeSource("f-b", 1, 0, 1);
    const fewA = makeSource("f-a", 1, 0, 1);

    const sorted = sortSourcesForPlayback([manyFails, fewPrio2, fewB, fewA]);

    assert.deepEqual(
      sorted.map((s) => s.id),
      ["f-a", "f-b", "f-p2", "f-many"],
    );
  });

  it("desempata fallidas en esta sesión por priority ASC e id ASC", () => {
    const sorted = sortSourcesForPlayback(
      [
        makeSource("x-2", 2, 5, 5, "2026-12-23T12:00:00.000Z"),
        makeSource("x-b", 1, 0, 0, null),
        makeSource("x-a", 1, 0, 4, null),
      ],
      ["x-2", "x-b", "x-a"],
    );

    assert.deepEqual(
      sorted.map((s) => s.id),
      ["x-a", "x-b", "x-2"],
    );
  });
});

describe("matchChannelsForEvent", () => {
  it("no genera falsos positivos por subcadena entre canales de la misma plataforma", async () => {
    const { addChannel, emptyCatalog, matchChannelsForEvent, updateChannel } = await import("../src/index.ts");
    const c1 = addChannel(emptyCatalog(), { name: "Red Arena Liga HD", acestreamId: "a".repeat(40) });
    const u1 = updateChannel(c1.catalog, c1.channel.id, { broadcaster: "Red Arena Liga", sports: ["football"] });
    const c2 = addChannel(u1.catalog, { name: "Red Arena F1", acestreamId: "b".repeat(40) });
    const u2 = updateChannel(c2.catalog, c2.channel.id, { broadcaster: "Red Arena", sports: ["f1"] });
    const c3 = addChannel(u2.catalog, { name: "Red Arena NBA", acestreamId: "c".repeat(40) });
    const u3 = updateChannel(c3.catalog, c3.channel.id, { broadcaster: "Red Arena", sports: ["nba"] });

    const matched = matchChannelsForEvent(
      { sport: "football", broadcasters: ["Red Arena Liga"] },
      u3.catalog.channels,
    );
    assert.deepEqual(matched.map((ch) => ch.name), ["Red Arena Liga HD"]);
  });
});
