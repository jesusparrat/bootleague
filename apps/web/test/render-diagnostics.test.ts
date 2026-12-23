import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { formatIncidentClock } from "../src/render-diagnostics.ts";

describe("render-diagnostics", () => {
  it("formatIncidentClock usa Europe/Madrid con segundos", () => {
    const utcMs = Date.UTC(2026, 5, 15, 10, 30, 45);
    assert.match(formatIncidentClock(utcMs), /^\d{2}:\d{2}:\d{2}$/);
    assert.equal(formatIncidentClock(utcMs), "12:30:45");
  });
});