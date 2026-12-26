import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  decidePairLanding,
  dismissIosStandaloneNotice,
  IOS_STANDALONE_NOTICE_DISMISSED_KEY,
  isIosStandaloneNoticeDismissed,
  pairingShareUrl,
  redeemPairAndEnter,
  runPairLanding,
  takePairCodeFromLocation,
  urlWithoutPairParam,
} from "../src/pairing-link.ts";

describe("enlace ?pair= y auto-vinculación", () => {
  it("arma un enlace con el código y nunca con un token", () => {
    const url = pairingShareUrl("https://msi-jesus.tailba89b3.ts.net", "123456");
    assert.equal(url, "https://msi-jesus.tailba89b3.ts.net/?pair=123456");
    assert.equal(url.includes("token"), false);
  });

  it("limpia pair de la URL con replaceState", () => {
    const calls: string[] = [];
    const historyLike = {
      state: { keep: true },
      replaceState(_data: unknown, _unused: string, url?: string | null) {
        calls.push(String(url));
      },
    };
    const code = takePairCodeFromLocation(
      { href: "http://127.0.0.1:8080/?pair=654321&x=1", search: "?pair=654321&x=1" },
      historyLike,
    );
    assert.equal(code, "654321");
    assert.deepEqual(calls, ["/?x=1"]);
    assert.equal(urlWithoutPairParam("http://127.0.0.1:8080/?pair=654321"), "/");
  });

  it("canjea una sola vez si no hay sesión y no reintenta al fallar", async () => {
    const historyCalls: string[] = [];
    const redeemed: string[] = [];
    const errors: string[] = [];
    const historyLike = {
      state: null,
      replaceState(_data: unknown, _unused: string, url?: string | null) {
        historyCalls.push(String(url));
      },
    };
    const loc = { href: "http://127.0.0.1/?pair=123456", search: "?pair=123456" };
    const first = await runPairLanding(loc, historyLike, {
      authenticated: false,
      role: null,
      redeem: async (code) => {
        redeemed.push(code);
        throw new Error("El código no vale o ha caducado.");
      },
      onInvalid: (message) => errors.push(message),
      onKeepSession: (message) => errors.push(message),
      onRedeemStart: () => undefined,
      onRedeemError: (message) => errors.push(message),
    });
    assert.equal(first.kind, "redeem");
    assert.deepEqual(redeemed, ["123456"]);
    assert.deepEqual(historyCalls, ["/"]);
    assert.deepEqual(errors, ["El código no vale o ha caducado."]);

    const second = await runPairLanding(
      { href: "http://127.0.0.1/", search: "" },
      historyLike,
      {
        authenticated: false,
        role: null,
        redeem: async (code) => {
          redeemed.push(code);
        },
        onInvalid: (message) => errors.push(message),
        onKeepSession: (message) => errors.push(message),
        onRedeemStart: () => undefined,
        onRedeemError: (message) => errors.push(message),
      },
    );
    assert.equal(second.kind, "ignore");
    assert.deepEqual(redeemed, ["123456"]);
  });

  it("no pisa una sesión admin y solo avisa", async () => {
    let redeemed = 0;
    const notices: string[] = [];
    const decision = await runPairLanding(
      { href: "http://127.0.0.1/?pair=123456", search: "?pair=123456" },
      { state: null, replaceState() { /* ya se limpia */ } },
      {
        authenticated: true,
        role: "admin",
        redeem: async () => {
          redeemed += 1;
        },
        onInvalid: () => undefined,
        onKeepSession: (message) => notices.push(message),
        onRedeemStart: () => undefined,
        onRedeemError: () => undefined,
      },
    );
    assert.equal(decision.kind, "keep-session");
    assert.equal(redeemed, 0);
    assert.match(notices[0] ?? "", /administración/);
    assert.equal(decidePairLanding({ code: "12", authenticated: false, role: null }).kind, "invalid");
  });

  it("decide mantener o sustituir sesión previa y conserva token si /v1/catalog falla temporalmente tras canje", async () => {
    const decision = decidePairLanding({
      code: "654321",
      authenticated: true,
      role: "lector",
    });
    assert.equal(decision.kind, "keep-session");
    if (decision.kind === "keep-session") {
      assert.equal(decision.code, "654321");
    }

    const saved: string[] = [];
    const result = await redeemPairAndEnter({
      code: "654321",
      redeem: async () => "nuevo-token-201",
      saveToken: (token) => saved.push(token),
      enter: async () => "network-error",
    });
    assert.deepEqual(saved, ["nuevo-token-201"]);
    assert.equal(result.status, "network-error");
    if (result.status === "network-error") {
      assert.equal(result.token, "nuevo-token-201");
      assert.match(result.message, /Reintenta sin volver a vincular/i);
    }

    const iosOk = await redeemPairAndEnter({
      code: "123456",
      redeem: async () => "tok-ios",
      saveToken: () => undefined,
      enter: async () => "ok",
      userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
    });
    assert.equal(iosOk.status, "ok");
    if (iosOk.status === "ok") {
      assert.match(iosOk.note ?? "", /pantalla de inicio/i);
    }
  });

  it("persiste el cierre del aviso de iOS con clave versionada y tolera fallos de localStorage", () => {
    const store = new Map<string, string>();
    const fakeStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
    };
    assert.equal(isIosStandaloneNoticeDismissed(fakeStorage), false);
    assert.equal(dismissIosStandaloneNotice(fakeStorage), true);
    assert.equal(store.get(IOS_STANDALONE_NOTICE_DISMISSED_KEY), "1");
    assert.equal(isIosStandaloneNoticeDismissed(fakeStorage), true);

    const throwingStorage = {
      getItem: () => {
        throw new Error("SecurityError");
      },
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
    };
    assert.equal(isIosStandaloneNoticeDismissed(throwingStorage), false);
    assert.equal(dismissIosStandaloneNotice(throwingStorage), false);
  });
});
