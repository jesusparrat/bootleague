import { test, expect, type Page } from "@playwright/test";

const TOKEN = process.env.BOOTLEAGUE_TOKEN ?? "";
if (!TOKEN) throw new Error("Falta BOOTLEAGUE_TOKEN");

const ACE_ONE = "4444444444444444444444444444444444444444";
const ACE_TWO = "5555555555555555555555555555555555555555";

async function openGate(page: Page) {
  await page.goto("/");
  await page.evaluate(() => {
    sessionStorage.clear();
    localStorage.clear();
  });
  await page.goto("/");
  await expect(page.locator("#pair-redeem-form")).toBeVisible();
}

async function loginManual(page: Page) {
  await openGate(page);
  await page.locator("#gate-manual-details summary").click();
  await page.locator("#gate input[name=token]").fill(TOKEN);
  await page.locator("#gate").getByRole("button", { name: "Entrar" }).click();
  await expect(page.locator("#app")).toBeVisible();
}

async function clearCatalog(page: Page) {
  await page.evaluate(async (token) => {
    const auth = { authorization: `Bearer ${token}` };
    const res = await fetch("/v1/catalog", { headers: auth });
    if (!res.ok) return;
    const catalog = await res.json() as { channels: { id: string }[]; events: { id: string }[] };
    for (const ev of catalog.events) {
      await fetch(`/v1/events/${ev.id}`, { method: "DELETE", headers: auth });
    }
    for (const ch of catalog.channels) {
      await fetch(`/v1/channels/${ch.id}`, { method: "DELETE", headers: auth });
    }
  }, TOKEN);
}

async function addChannel(page: Page, name: string, group: string, ace: string, quality = "FHD") {
  await page.locator("#settings-open").click();
  const add = page.locator("#add");
  await add.locator('input[name="name"]').fill(name);
  await add.locator('input[name="group"]').fill(group);
  await add.locator('input[name="ace"]').fill(ace);
  await add.locator('select[name="quality"]').selectOption(quality);
  await add.getByRole("button", { name: "Añadir canal" }).click();
  await expect(page.locator("#add-error")).toContainText("Canal añadido");
  await page.locator("#settings-close").click();
}

test.describe("Ola 9.1 regresiones PWA", () => {
  test.afterEach(async ({ page }) => {
    await clearCatalog(page).catch(() => undefined);
  });

  test("sanitiza '123 456' al escribir o pegar y evita doble envío al canjear código", async ({ page }) => {
    let redeemCalls = 0;
    let lastCode = "";
    let releaseRedeem!: () => void;
    const redeemGate = new Promise<void>((resolve) => {
      releaseRedeem = resolve;
    });

    await page.route("**/v1/pairing/redeem", async (route) => {
      redeemCalls += 1;
      const body = route.request().postDataJSON() as { code?: string };
      lastCode = body?.code ?? "";
      await redeemGate;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ token: TOKEN }),
      });
    });

    await openGate(page);
    const form = page.locator("#pair-redeem-form");
    const codeInput = form.locator('input[name="code"]');
    await codeInput.fill("123 456");
    await expect(codeInput).toHaveValue("123456");

    const submitBtn = form.locator('button[type="submit"]');
    await submitBtn.click();
    await expect(submitBtn).toBeDisabled();
    await expect(submitBtn).toHaveText("Canjeando...");
    // Intento de doble clic mientras la petición sigue en curso: no debe enviar otra petición.
    await submitBtn.click({ force: true });
    await page.waitForTimeout(100);
    expect(redeemCalls).toBe(1);
    expect(lastCode).toBe("123456");

    releaseRedeem();
    await expect(page.locator("#app")).toBeVisible();
    expect(redeemCalls).toBe(1);
  });

  test("oculta #fullscreen-exit con controles ocultos, mantiene estable el selector de fuentes durante polling y preserva foco en chips de grupo", async ({ page }) => {
    await loginManual(page);
    await clearCatalog(page);
    await page.reload();
    await expect(page.locator("#app")).toBeVisible();

    await addChannel(page, "Canal Estable", "Fútbol", ACE_ONE, "FHD");
    await addChannel(page, "Canal Estable", "Fútbol", ACE_TWO, "HD");
    await addChannel(page, "Canal Tenis", "Tenis", ACE_TWO, "HD");

    // 1. Foco por teclado en chips de grupo se preserva al activarlos.
    const tenisChip = page.locator("#groups button", { hasText: "Tenis" });
    await tenisChip.focus();
    await expect(tenisChip).toBeFocused();
    await page.keyboard.press("Enter");
    const tenisChipAfter = page.locator("#groups button", { hasText: "Tenis" });
    await expect(tenisChipAfter).toHaveAttribute("aria-pressed", "true");
    await expect(tenisChipAfter).toBeFocused();

    // Volvemos a Todos para abrir el canal con 2 fuentes.
    const todosChip = page.locator("#groups button", { hasText: "Todos" });
    await todosChip.focus();
    await page.keyboard.press("Space");
    await expect(page.locator("#groups button", { hasText: "Todos" })).toBeFocused();

    // 2. Reproducción + estabilidad del selector de fuentes durante polling de /stat cada 2 s.
    let statCalls = 0;
    await page.route("**/v1/sessions/*/stat", async (route) => {
      statCalls += 1;
      await route.continue();
    });

    await page.locator(".channel-play", { hasText: "Canal Estable" }).click();
    await page.waitForFunction(
      () => {
        const video = document.querySelector("video");
        return Boolean(video && video.readyState >= 2 && !video.paused && video.currentTime > 0);
      },
      { timeout: 60_000 },
    );

    // 3. #fullscreen-exit se oculta cuando .frame[data-controls-visible="false"].
    const exitBtn = page.locator("#fullscreen-exit");
    await page.evaluate(() => {
      const btn = document.querySelector<HTMLButtonElement>("#fullscreen-exit");
      const frame = document.querySelector<HTMLElement>("#stage-frame");
      if (btn && frame) {
        btn.hidden = false;
        frame.dataset.controlsVisible = "false";
      }
    });
    await expect(exitBtn).toHaveCSS("opacity", "0");
    await expect(exitBtn).toHaveCSS("pointer-events", "none");

    await page.evaluate(() => {
      const frame = document.querySelector<HTMLElement>("#stage-frame");
      if (frame) frame.dataset.controlsVisible = "true";
    });
    await expect(exitBtn).toHaveCSS("opacity", "1");
    await expect(exitBtn).not.toHaveCSS("pointer-events", "none");
    await page.evaluate(() => {
      const btn = document.querySelector<HTMLButtonElement>("#fullscreen-exit");
      if (btn) btn.hidden = true;
    });

    // Abrimos selector de fuentes, marcamos el nodo DOM de la segunda opción y esperamos varios polls.
    await page.locator("#sources-toggle").click();
    await expect(page.locator("#sources-panel")).toBeVisible();
    const secondChip = page.locator('.source-chip[aria-pressed="false"]');
    await secondChip.focus();
    await secondChip.evaluate((el) => {
      (el as HTMLElement).dataset.stabilityToken = "alive";
    });

    const statsBefore = statCalls;
    await expect.poll(() => statCalls, { timeout: 15_000 }).toBeGreaterThanOrEqual(statsBefore + 1);

    // El panel sigue abierto, el mismo nodo DOM sigue intacto (sin replaceChildren) y mantiene el foco.
    await expect(page.locator("#sources-panel")).toBeVisible();
    await expect(secondChip).toHaveAttribute("data-stability-token", "alive");
    await expect(secondChip).toBeFocused();

    await page.locator("#stop").click();
    await expect(page.locator("#stop")).toBeDisabled();
  });
});
