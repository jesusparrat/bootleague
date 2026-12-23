import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { STAT_POLL_FAST_MS, STAT_POLL_SLOW_MS, STAT_POLLS_UNTIL_SLOW, statPollIntervalMs } from "../src/stat-poll.ts";

describe("polling adaptativo de /stat", () => {
  it("arranca rápido mientras conecta", () => {
    assert.equal(statPollIntervalMs("connecting", 0), STAT_POLL_FAST_MS);
    assert.equal(statPollIntervalMs("ready", 10), STAT_POLL_FAST_MS);
  });

  it("se espacia cuando la reproducción lleva estable", () => {
    assert.equal(statPollIntervalMs("playing", STAT_POLLS_UNTIL_SLOW - 1), STAT_POLL_FAST_MS);
    assert.equal(statPollIntervalMs("playing", STAT_POLLS_UNTIL_SLOW), STAT_POLL_SLOW_MS);
  });
});
describe("readStatError", () => {
  it("acepta los valores del contrato y descarta el resto", async () => {
    const { readStatError } = await import("../src/stat-poll.ts");
    assert.equal(readStatError("timeout"), "timeout");
    assert.equal(readStatError("no_stat_url"), "no_stat_url");
    assert.equal(readStatError("otra_cosa"), undefined);
    assert.equal(readStatError(undefined), undefined);
  });
});
