import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { Window as HappyWindow } from "happy-dom";
import { copyTextSafe } from "../src/clipboard-copy.ts";
import { pairingShareUrl } from "../src/pairing-link.ts";
import { paintPairingOffer } from "../src/pairing-offer.ts";

const testDir = dirname(fileURLToPath(import.meta.url));
const html = readFileSync(join(testDir, "../index.html"), "utf8");

let happyWindow: HappyWindow | undefined;
let saved: Record<string, unknown> = {};

function installDom() {
  happyWindow = new HappyWindow({ url: "http://127.0.0.1:8080/" });
  happyWindow.document.write(html);
  saved = {
    document: globalThis.document,
    window: globalThis.window,
    HTMLElement: globalThis.HTMLElement,
  };
  globalThis.document = happyWindow.document as unknown as Document;
  globalThis.window = happyWindow as unknown as Window & typeof globalThis;
  globalThis.HTMLElement = happyWindow.HTMLElement as unknown as typeof HTMLElement;
}

function restoreDom() {
  for (const [key, value] of Object.entries(saved)) {
    (globalThis as Record<string, unknown>)[key] = value;
  }
  saved = {};
  happyWindow?.happyDOM.close();
  happyWindow = undefined;
}

describe("UI de vinculación con QR en Ajustes", () => {
  before(installDom);
  after(restoreDom);

  it("muestra el QR SVG y el enlace ?pair= sin token, y copia el enlace", async () => {
    const code = "123456";
    const token = "clave-permanente-no-debe-salir";
    const origin = "http://127.0.0.1:8080";
    const codeEl = document.querySelector<HTMLElement>("#pair-code");
    const qrEl = document.querySelector<HTMLElement>("#pair-qr");
    const linkEl = document.querySelector<HTMLElement>("#pair-link");
    const copyLink = document.querySelector<HTMLButtonElement>("#pair-copy-link");
    assert.ok(codeEl && qrEl && linkEl && copyLink);
    assert.equal(copyLink.textContent, "Copiar enlace");

    const url = paintPairingOffer({ codeEl, qrEl, linkEl }, origin, code, token);
    assert.equal(codeEl.textContent, code);
    assert.equal(url, pairingShareUrl(origin, code));
    assert.equal(linkEl.textContent, url);
    assert.match(url, /\?pair=123456$/);
    assert.equal(url.includes(token), false);
    assert.equal(url.includes("token="), false);
    assert.equal(qrEl.hidden, false);
    const svg = qrEl.querySelector("svg");
    assert.ok(svg);
    assert.equal(svg.getAttribute("role"), "img");
    assert.ok(svg.querySelector("rect"));
    assert.match(qrEl.innerHTML, /fill="#ffffff"/);

    let written = "";
    const outcome = await copyTextSafe(url, {
      writeText: async (text: string) => {
        written = text;
      },
    });
    assert.equal(outcome, "copied");
    assert.equal(written, url);
    assert.equal(written.includes(token), false);

    const fallback = await copyTextSafe(url, undefined);
    assert.equal(fallback, "manual");
  });
});
