import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ANDROID_IN_APP_NOTE,
  detectInviteBrowserContext,
  inviteBrowserNotice,
  inviteShareUrl,
  IOS_OPEN_IN_SAFARI_NOTE,
  IOS_SAFARI_BEFORE_ACTIVATION_NOTE,
  takeInviteTokenFromLocation,
} from "../src/invite-link.ts";

describe("invite-link: fragmento #invite y detección de navegador iOS", () => {
  it("lee #invite solo del fragmento, limpia el hash con replaceState e ignora ?invite en query", () => {
    const replaced: string[] = [];
    const historyLike = {
      state: null,
      replaceState(_data: unknown, _unused: string, url?: string | null) {
        if (typeof url === "string") replaced.push(url);
      },
    };

    // ?invite= en query no se acepta nunca
    const fromQuery = takeInviteTokenFromLocation(
      { href: "https://tv.example/?invite=secret-token", search: "?invite=secret-token", hash: "" },
      historyLike,
    );
    assert.equal(fromQuery, null);
    assert.deepEqual(replaced, []);

    // #invite= en fragmento sí se extrae y se borra de la URL
    const fromHash = takeInviteTokenFromLocation(
      { href: "https://tv.example/#invite=abc123_XYZ", search: "", hash: "#invite=abc123_XYZ" },
      historyLike,
    );
    assert.deepEqual(fromHash, {
      token: "abc123_XYZ",
      shareUrl: inviteShareUrl("https://tv.example", "abc123_XYZ"),
    });
    assert.deepEqual(replaced, ["/"]);
  });

  it("muestra aviso 'Abre en Safari' en navegadores embebidos o no-Safari de iOS", () => {
    const iosWhatsApp = detectInviteBrowserContext({
      userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 WhatsApp/2.24.0",
    });
    assert.equal(iosWhatsApp.isIos, true);
    assert.equal(iosWhatsApp.isInAppBrowser, true);
    assert.equal(iosWhatsApp.needsOpenInSafari, true);
    assert.equal(inviteBrowserNotice(iosWhatsApp), IOS_OPEN_IN_SAFARI_NOTE);

    const iosChrome = detectInviteBrowserContext({
      userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.0.0 Mobile/15E148 Safari/604.1",
    });
    assert.equal(iosChrome.needsOpenInSafari, true);
    assert.equal(inviteBrowserNotice(iosChrome), IOS_OPEN_IN_SAFARI_NOTE);

    const iosSafari = detectInviteBrowserContext({
      userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
      standalone: false,
    });
    assert.equal(iosSafari.needsOpenInSafari, false);
    assert.equal(inviteBrowserNotice(iosSafari), IOS_SAFARI_BEFORE_ACTIVATION_NOTE);

    const iosStandalone = detectInviteBrowserContext({
      userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
      standalone: true,
    });
    assert.equal(inviteBrowserNotice(iosStandalone), null);

    const androidInApp = detectInviteBrowserContext({
      userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel 8; wv) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36 Instagram",
    });
    assert.equal(androidInApp.isIos, false);
    assert.equal(androidInApp.isInAppBrowser, true);
    assert.equal(inviteBrowserNotice(androidInApp), ANDROID_IN_APP_NOTE);
  });
});
