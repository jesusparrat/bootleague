import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { manualClock } from "../src/clock.ts";
import { createPairingManager } from "../src/pairing.ts";
import { filterEvents } from "../src/payloads.ts";
import type { AgendaEvent } from "@bootleague/domain";
import { ace, headers, startStack } from "./stack.ts";

async function pairLector(base: string, name: string): Promise<string> {
  const issuedRes = await fetch(`${base}/v1/pairing`, {
    method: "POST",
    headers: headers(),
  });
  assert.equal(issuedRes.status, 201);
  const { code } = (await issuedRes.json()) as { code: string };
  const redeemRes = await fetch(`${base}/v1/pairing/redeem`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code, name }),
  });
  assert.equal(redeemRes.status, 201);
  const { token } = (await redeemRes.json()) as { token: string };
  return token;
}

describe("Ola 8A gateway", () => {
  it("pairing.ts permite canjear un código válido tras varios códigos erróneos desde la misma IP", () => {
    const clock = manualClock(Date.parse("2026-12-26T10:00:00.000Z"));
    const pairing = createPairingManager({
      clock,
      maxFailures: 5,
      rateWindowMs: 60_000,
    });
    const issued = pairing.issue();
    const ip = "127.0.0.1";

    for (let i = 0; i < 6; i += 1) {
      const code = String(900_000 + i);
      const res = pairing.redeem(code, ip);
      assert.equal(res.ok, false);
      if (i < 5) assert.equal(res.status, 401);
      else assert.equal(res.status, 429);
    }

    // Aunque los intentos erróneos estén en 429, el código válido coincide y se canjea.
    const valid = pairing.redeem(issued.code, ip);
    assert.deepEqual(valid, { ok: true });
  });

  it("filterEvents interpreta from/to como días completos en Europe/Madrid (00:30 CET del día 27)", () => {
    const event: AgendaEvent = {
      id: "ev-0030",
      sport: "football",
      competition: "Liga",
      title: "Partido nocturno",
      home: "A",
      away: "B",
      // 2026-12-26T23:30:00.000Z son las 00:30 CET del 27 de diciembre en Madrid.
      startsAt: "2026-12-26T23:30:00.000Z",
      timeKnown: true,
      durationEstMin: 110,
      broadcasters: ["DAZN LaLiga"],
      source: "manual",
      confidence: "confirmed",
    };

    const day26 = filterEvents(
      [event],
      new URLSearchParams({ from: "2026-12-26", to: "2026-12-26" }),
    );
    assert.deepEqual(day26, []);

    const day27 = filterEvents(
      [event],
      new URLSearchParams({ from: "2026-12-27", to: "2026-12-27" }),
    );
    assert.equal(day27.length, 1);
    assert.equal(day27[0]?.id, "ev-0030");
  });

  it("DELETE /v1/sessions/:id/viewers/:playbackId rechaza playbackId ajeno para lector y permite al dueño o admin", async () => {
    const stack = await startStack();
    try {
      const addRes = await fetch(`${stack.base}/v1/channels`, {
        method: "POST",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({ name: "Canal", acestreamId: ace("a") }),
      });
      assert.equal(addRes.status, 201);

      const tokenA = await pairLector(stack.base, "Dispositivo A");
      const tokenB = await pairLector(stack.base, "Dispositivo B");

      const openA = await fetch(`${stack.base}/v1/sessions`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${tokenA}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ aceId: ace("a") }),
      });
      assert.equal(openA.status, 201);
      const sessionA = (await openA.json()) as { sessionId: string; playbackId: string };

      const openB = await fetch(`${stack.base}/v1/sessions`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${tokenB}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ aceId: ace("a") }),
      });
      assert.equal(openB.status, 201);
      const sessionB = (await openB.json()) as { sessionId: string; playbackId: string };

      // Lector B intenta liberar el playbackId de Lector A -> 403.
      const forbidden = await fetch(
        `${stack.base}/v1/sessions/${sessionA.sessionId}/viewers/${sessionA.playbackId}`,
        {
          method: "DELETE",
          headers: { authorization: `Bearer ${tokenB}` },
        },
      );
      assert.equal(forbidden.status, 403);

      // Lector A sí puede liberar su propio playbackId -> 200.
      const ownRelease = await fetch(
        `${stack.base}/v1/sessions/${sessionA.sessionId}/viewers/${sessionA.playbackId}`,
        {
          method: "DELETE",
          headers: { authorization: `Bearer ${tokenA}` },
        },
      );
      assert.equal(ownRelease.status, 200);

      // Admin puede liberar el playbackId de Lector B -> 200.
      const adminRelease = await fetch(
        `${stack.base}/v1/sessions/${sessionB.sessionId}/viewers/${sessionB.playbackId}`,
        {
          method: "DELETE",
          headers: headers(),
        },
      );
      assert.equal(adminRelease.status, 200);
    } finally {
      await stack.close();
    }
  });
});
