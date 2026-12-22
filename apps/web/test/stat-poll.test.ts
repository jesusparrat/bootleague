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