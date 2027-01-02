import { test, expect, type Page } from "@playwright/test";

const TOKEN = process.env.BOOTLEAGUE_TOKEN ?? "";
if (!TOKEN) throw new Error("Falta BOOTLEAGUE_TOKEN");

async function enterWithKey(page: Page) {
  await page.goto("/");
  await page.evaluate(() => {
    sessionStorage.clear();
    localStorage.clear();
  });
  await page.goto("/");
  await page.locator("#gate-manual-details summary").click();
  await page.locator("#gate input[name=token]").fill(TOKEN);
  await page.locator("#gate").getByRole("button", { name: "Entrar" }).click();
  await expect(page.locator("#app")).toBeVisible();
}

async function simulateGatewayRestart(page: Page) {
  const remaining = {
    capabilities: 2,
    catalog: 2,
    me: 2,
  };
  const failWhileRestarting = async (route: { request: () => { url: () => string }; fulfill: (r: { status: number; body: string }) => Promise<void>; continue: () => Promise<void> }, key: keyof typeof remaining) => {
    if (remaining[key] > 0) {
      remaining[key] -= 1;
      await route.fulfill({ status: 502, body: "bad gateway" });
      return;
    }
    await route.continue();
  };
  await page.route("**/v1/capabilities", (route) => failWhileRestarting(route, "capabilities"));
  await page.route("**/v1/catalog", (route) => failWhileRestarting(route, "catalog"));
  await page.route("**/v1/me", (route) => failWhileRestarting(route, "me"));
}

test.describe("La sesión sobrevive a un reinicio del gateway", () => {
  test("con clave, recargar durante el reinicio mantiene la sesión y no llama a logout", async ({ page }) => {
    let logoutCalls = 0;
    await page.route("**/v1/auth/logout", async (route) => {
      logoutCalls += 1;
      await route.continue();
    });

    await enterWithKey(page);
    await simulateGatewayRestart(page);
    await page.reload();
    await expect(page.locator("#app")).toBeVisible({ timeout: 30_000 });
    await expect(page.locator("#gate-panel")).toBeHidden();
    expect(logoutCalls).toBe(0);
    expect(await page.evaluate(() => localStorage.getItem("bootleague.token"))).toBe(TOKEN);
  });

  test("con cookie de invitado, recargar durante el reinicio mantiene la sesión y no revoca el dispositivo", async ({
    browser,
    baseURL,
  }) => {
    const origin = baseURL ?? "http://127.0.0.1:8080";
    const adminContext = await browser.newContext({ baseURL: origin });
    const guestContext = await browser.newContext({ baseURL: origin });
    try {
      const adminPage = await adminContext.newPage();
      await enterWithKey(adminPage);
      await adminPage.locator("#settings-open").click();
      const accountsSlot = adminPage.locator("#accounts-panel-slot");
      await expect(accountsSlot).toBeVisible();
      await accountsSlot.locator("input[name=name]").fill("Casa reinicio E2E");
      await accountsSlot.getByRole("button", { name: "Crear cuenta" }).click();
      await expect(accountsSlot.getByText("Casa reinicio E2E", { exact: true })).toBeVisible();
      const row = accountsSlot.locator(".device-row", { hasText: "Casa reinicio E2E" }).first();
      await row.getByRole("button", { name: "Crear invitación" }).click();
      const inviteUrlEl = accountsSlot.locator(".account-invite-url");
      await expect(inviteUrlEl).toBeVisible();
      const inviteUrl = (await inviteUrlEl.textContent())?.trim() ?? "";
      expect(inviteUrl).toContain("/#invite=");

      const guestPage = await guestContext.newPage();
      let logoutCalls = 0;
      await guestPage.route("**/v1/auth/logout", async (route) => {
        logoutCalls += 1;
        await route.continue();
      });
      await guestPage.goto(inviteUrl);
      await expect(guestPage.locator("#invite-panel")).toBeVisible();
      await guestPage.locator("#invite-redeem-name").fill("Movil reinicio");
      await guestPage.locator("#invite-redeem-submit").click();
      await expect(guestPage.locator("#app")).toBeVisible();
      expect(await guestPage.evaluate(() => localStorage.getItem("bootleague.token"))).toBeNull();

      await simulateGatewayRestart(guestPage);
      await guestPage.reload();
      await expect(guestPage.locator("#app")).toBeVisible({ timeout: 30_000 });
      await expect(guestPage.locator("#gate-panel")).toBeHidden();
      expect(logoutCalls).toBe(0);

      const me = await guestPage.evaluate(async () => {
        const res = await fetch("/v1/me", { credentials: "same-origin" });
        return { status: res.status, body: await res.json() as { role?: string } };
      });
      expect(me.status).toBe(200);
      expect(me.body.role).toBe("lector");
    } finally {
      await adminContext.close();
      await guestContext.close();
    }
  });
});
