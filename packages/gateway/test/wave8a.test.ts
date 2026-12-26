import assert from "node:assert/strict";
import type { IncomingMessage } from "node:http";
import { describe, it } from "node:test";
import { manualClock } from "../src/clock.ts";
import { createPairingManager } from "../src/pairing.ts";
import { filterEvents } from "../src/payloads.ts";
import { pairingClientKey } from "../src/server.ts";
import type { AgendaEvent } from "@bootleague/domain";
import { ace, headers, startStack } from "./stack.ts";

function makeEvent(id: string, startsAt: string): AgendaEvent {
  return {
    id,
    sport: "football",
    competition: "Liga",
    title: `Evento ${id}`,
    home: "A",
    away: "B",
    startsAt,
    timeKnown: true,
    durationEstMin: 110,
    broadcasters: ["DAZN LaLiga"],
    source: "manual",
    confidence: "confirmed",
  };
}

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

describe("Ola 8A gateway (endurecimiento Astra)", () => {
  it("P1.1: tras alcanzar el límite del cliente, ni un código válido se canjea (429, cero oráculo) y otro cliente sí puede", () => {
    const clock = manualClock(Date.parse("2026-12-26T10:00:00.000Z"));
    const pairing = createPairingManager({
      clock,
      maxFailures: 10,
      maxGlobalFailures: 30,
      rateWindowMs: 60_000,
    });
    const issued = pairing.issue();

    for (let i = 0; i < 10; i += 1) {
      const res = pairing.redeem(String(900_000 + i), "ts:alice");
      assert.deepEqual(res, { ok: false, status: 401, error: "pairing_invalid_or_expired" });
    }

    // Cliente limitado: incluso el código VÁLIDO devuelve 429 (sin oráculo).
    assert.deepEqual(pairing.redeem(issued.code, "ts:alice"), {
      ok: false,
      status: 429,
      error: "too_many_attempts",
    });

    // Otro cliente legítimo con distinta identidad sí puede canjearlo.
    assert.deepEqual(pairing.redeem(issued.code, "ts:bob"), { ok: true });

    // El contador global NO se borra tras un canje válido: 20 fallos más de terceros alcanzan 30.
    for (let i = 0; i < 20; i += 1) {
      const res = pairing.redeem(String(800_000 + i), `ts:user-${i}`);
      assert.equal(res.ok, false);
      assert.equal(res.status, 401);
    }
    const fresh = pairing.issue();
    assert.deepEqual(pairing.redeem(fresh.code, "ts:charlie"), {
      ok: false,
      status: 429,
      error: "too_many_attempts",
    });
  });

  it("P2.5: filterEvents respeta Europe/Madrid en DST (23h, 25h), 00:30 verano/invierno, 23:59:59, 00:00:00, fin de año y fecha inválida", () => {
    const winter0030 = makeEvent("inv-0030", "2026-12-26T23:30:00.000Z"); // 00:30 CET del 27-dic
    const summer0030 = makeEvent("ver-0030", "2026-07-14T22:30:00.000Z"); // 00:30 CEST del 15-jul
    const dstSpringStart = makeEvent("spring-start", "2026-03-28T23:00:00.000Z"); // 00:00:00 CET del 29-mar (día de 23h)
    const dstSpringEnd = makeEvent("spring-end", "2026-03-29T21:59:59.000Z"); // 23:59:59 CEST del 29-mar
    const dstSpringNext = makeEvent("spring-next", "2026-03-29T22:00:00.000Z"); // 00:00:00 CEST del 30-mar
    const dstFallStart = makeEvent("fall-start", "2026-10-24T22:00:00.000Z"); // 00:00:00 CEST del 25-oct (día de 25h)
    const dstFallEnd = makeEvent("fall-end", "2026-10-25T22:59:59.000Z"); // 23:59:59 CET del 25-oct
    const dstFallNext = makeEvent("fall-next", "2026-10-25T23:00:00.000Z"); // 00:00:00 CET del 26-oct
    const yearEnd = makeEvent("nye", "2026-12-31T22:59:59.000Z"); // 23:59:59 CET del 31-dic
    const newYear = makeEvent("nyd", "2026-12-31T23:00:00.000Z"); // 00:00:00 CET del 1-ene-2027

    const all = [
      winter0030,
      summer0030,
      dstSpringStart,
      dstSpringEnd,
      dstSpringNext,
      dstFallStart,
      dstFallEnd,
      dstFallNext,
      yearEnd,
      newYear,
    ];

    assert.deepEqual(
      filterEvents(all, new URLSearchParams({ from: "2026-12-26", to: "2026-12-26" })).map((e) => e.id),
      [],
    );
    assert.deepEqual(
      filterEvents(all, new URLSearchParams({ from: "2026-12-27", to: "2026-12-27" })).map((e) => e.id),
      ["inv-0030"],
    );
    assert.deepEqual(
      filterEvents(all, new URLSearchParams({ from: "2026-07-15", to: "2026-07-15" })).map((e) => e.id),
      ["ver-0030"],
    );
    assert.deepEqual(
      filterEvents(all, new URLSearchParams({ from: "2026-03-29", to: "2026-03-29" })).map((e) => e.id),
      ["spring-start", "spring-end"],
    );
    assert.deepEqual(
      filterEvents(all, new URLSearchParams({ from: "2026-10-25", to: "2026-10-25" })).map((e) => e.id),
      ["fall-start", "fall-end"],
    );
    assert.deepEqual(
      filterEvents(all, new URLSearchParams({ from: "2026-12-31", to: "2026-12-31" })).map((e) => e.id),
      ["nye"],
    );
    assert.deepEqual(
      filterEvents(all, new URLSearchParams({ from: "2027-01-01", to: "2027-01-01" })).map((e) => e.id),
      ["nyd"],
    );
    assert.throws(() => filterEvents(all, new URLSearchParams({ from: "2026-02-30" })));
  });

  it("P2.6: DELETE /v1/sessions/:id/viewers/:playbackId protege propiedad, devuelve 404 en inexistentes y es seguro ante concurrencia", async () => {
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

      const missingUuid = "00000000-0000-4000-8000-000000000000";
      // Sesión inexistente -> 404.
      const noSession = await fetch(
        `${stack.base}/v1/sessions/${missingUuid}/viewers/${sessionA.playbackId}`,
        { method: "DELETE", headers: { authorization: `Bearer ${tokenA}` } },
      );
      assert.equal(noSession.status, 404);

      // PlaybackId inexistente -> 404.
      const noPlayback = await fetch(
        `${stack.base}/v1/sessions/${sessionA.sessionId}/viewers/${missingUuid}`,
        { method: "DELETE", headers: { authorization: `Bearer ${tokenA}` } },
      );
      assert.equal(noPlayback.status, 404);

      // Lector B intenta liberar el playbackId de Lector A -> 403.
      const forbidden = await fetch(
        `${stack.base}/v1/sessions/${sessionA.sessionId}/viewers/${sessionA.playbackId}`,
        { method: "DELETE", headers: { authorization: `Bearer ${tokenB}` } },
      );
      assert.equal(forbidden.status, 403);

      // Dos DELETE concurrentes sobre el mismo viewer: uno 200 y el otro 404 (nunca 500).
      const [c1, c2] = await Promise.all([
        fetch(`${stack.base}/v1/sessions/${sessionA.sessionId}/viewers/${sessionA.playbackId}`, {
          method: "DELETE",
          headers: { authorization: `Bearer ${tokenA}` },
        }),
        fetch(`${stack.base}/v1/sessions/${sessionA.sessionId}/viewers/${sessionA.playbackId}`, {
          method: "DELETE",
          headers: { authorization: `Bearer ${tokenA}` },
        }),
      ]);
      const statuses = [c1.status, c2.status].sort((a, b) => a - b);
      assert.deepEqual(statuses, [200, 404]);

      // Viewer ya eliminado -> 404.
      const alreadyGone = await fetch(
        `${stack.base}/v1/sessions/${sessionA.sessionId}/viewers/${sessionA.playbackId}`,
        { method: "DELETE", headers: { authorization: `Bearer ${tokenA}` } },
      );
      assert.equal(alreadyGone.status, 404);

      // Admin puede liberar el playbackId de Lector B -> 200.
      const adminRelease = await fetch(
        `${stack.base}/v1/sessions/${sessionB.sessionId}/viewers/${sessionB.playbackId}`,
        { method: "DELETE", headers: headers() },
      );
      assert.equal(adminRelease.status, 200);
    } finally {
      await stack.close();
    }
  });

  it("pairingClientKey usa Tailscale-User-Login solo en loopback e ignora la cabecera desde IP remota", async () => {
    const fakeReq = (remoteAddress: string, login?: string) =>
      ({
        socket: { remoteAddress },
        headers: login ? { "tailscale-user-login": login } : {},
      }) as unknown as IncomingMessage;

    assert.equal(pairingClientKey(fakeReq("127.0.0.1", "Alice@Example.com")), "ts:alice@example.com");
    assert.equal(pairingClientKey(fakeReq("::1", "bob@example.com")), "ts:bob@example.com");
    assert.equal(pairingClientKey(fakeReq("::ffff:127.0.0.1", "carol@example.com")), "ts:carol@example.com");
    assert.equal(pairingClientKey(fakeReq("127.0.0.1")), "127.0.0.1");
    assert.equal(pairingClientKey(fakeReq("203.0.113.10", "spoofed@example.com")), "203.0.113.10");

    // Integración HTTP sobre loopback: 10 fallos de alice no bloquean el canje válido de bob.
    const stack = await startStack();
    try {
      const issuedRes = await fetch(`${stack.base}/v1/pairing`, {
        method: "POST",
        headers: headers(),
      });
      assert.equal(issuedRes.status, 201);
      const { code } = (await issuedRes.json()) as { code: string };

      for (let i = 0; i < 10; i += 1) {
        const failRes = await fetch(`${stack.base}/v1/pairing/redeem`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "tailscale-user-login": "alice@example.com",
          },
          body: JSON.stringify({ code: String(900_000 + i), name: "Alice" }),
        });
        assert.equal(failRes.status, 401);
      }

      const aliceBlocked = await fetch(`${stack.base}/v1/pairing/redeem`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "tailscale-user-login": "alice@example.com",
        },
        body: JSON.stringify({ code, name: "Alice" }),
      });
      assert.equal(aliceBlocked.status, 429);

      const bobAllowed = await fetch(`${stack.base}/v1/pairing/redeem`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "tailscale-user-login": "bob@example.com",
        },
        body: JSON.stringify({ code, name: "Bob" }),
      });
      assert.equal(bobAllowed.status, 201);
    } finally {
      await stack.close();
    }
  });

  it("filterEvents incluye eventos de día completo YYYY-MM-DD (timeKnown: false) en Europe/Madrid y fechas DST", () => {
    const allDayDst: AgendaEvent = {
      ...makeEvent("all-day-dst", "2026-03-29"),
      timeKnown: false,
    };
    const allDayFall: AgendaEvent = {
      ...makeEvent("all-day-fall", "2026-10-25"),
      timeKnown: false,
    };
    const events = [allDayDst, allDayFall];

    assert.deepEqual(
      filterEvents(events, new URLSearchParams({ from: "2026-03-28", to: "2026-03-28" })),
      [],
    );
    assert.deepEqual(
      filterEvents(events, new URLSearchParams({ from: "2026-03-29", to: "2026-03-29" })).map((e) => e.id),
      ["all-day-dst"],
    );
    assert.deepEqual(
      filterEvents(events, new URLSearchParams({ from: "2026-03-30", to: "2026-03-30" })),
      [],
    );
    assert.deepEqual(
      filterEvents(events, new URLSearchParams({ from: "2026-10-25", to: "2026-10-25" })).map((e) => e.id),
      ["all-day-fall"],
    );
  });
});
