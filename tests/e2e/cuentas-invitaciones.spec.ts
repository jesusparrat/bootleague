import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

const TOKEN = process.env.BOOTLEAGUE_TOKEN ?? "";
if (!TOKEN) throw new Error("Falta BOOTLEAGUE_TOKEN");

test.describe("Cuentas familiares, invitaciones por #fragment y cookie PWA", () => {
  test("admin crea cuenta e invitación, el familiar activa manualmente por botón POST y la revocación corta la sesión", async ({
    browser,
    baseURL,
  }) => {
    const origin = baseURL ?? "http://127.0.0.1:8080";
    const adminContext = await browser.newContext({ baseURL: origin });
    const familyContext = await browser.newContext({ baseURL: origin });
    try {
      const adminPage = await adminContext.newPage();
      await adminPage.goto("/");
      await adminPage.locator("#gate-manual-details summary").click();
      await adminPage.locator("#gate input[name=token]").fill(TOKEN);
      await adminPage.locator("#gate").getByRole("button", { name: "Entrar" }).click();
      await expect(adminPage.locator("#app")).toBeVisible();

      // Abrir Ajustes y crear cuenta + invitación
      await adminPage.locator("#settings-open").click();
      const accountsSlot = adminPage.locator("#accounts-panel-slot");
      await expect(accountsSlot).toBeVisible();
      await accountsSlot.locator("input[name=name]").fill("Familia E2E");
      await accountsSlot.getByRole("button", { name: "Crear cuenta" }).click();
      await expect(accountsSlot.getByText("Familia E2E", { exact: true })).toBeVisible();

      const row = accountsSlot.locator(".device-row", { hasText: "Familia E2E" }).first();
      await row.getByRole("button", { name: "Crear invitación" }).click();
      const inviteUrlEl = accountsSlot.locator(".account-invite-url");
      await expect(inviteUrlEl).toBeVisible();
      const inviteUrl = (await inviteUrlEl.textContent())?.trim() ?? "";
      expect(inviteUrl).toContain("/#invite=");

      // El familiar abre el enlace #invite=... : NO debe canjearse automáticamente al cargar
      const familyPage = await familyContext.newPage();
      await familyPage.goto(inviteUrl);
      await expect(familyPage.locator("#invite-panel")).toBeVisible();
      await expect(familyPage.locator("#app")).toBeHidden();
      expect(await familyPage.evaluate(() => window.location.hash)).toBe("");

      const axeGate = await new AxeBuilder({ page: familyPage }).analyze();
      expect(axeGate.violations).toEqual([]);

      // Canje manual mediante el botón POST "Activar mi acceso"
      await familyPage.locator("#invite-redeem-name").fill("Móvil Familiar");
      await familyPage.locator("#invite-redeem-submit").click();
      await expect(familyPage.locator("#app")).toBeVisible();

      // Sesión en cookie HttpOnly: localStorage y sessionStorage sin token
      expect(await familyPage.evaluate(() => localStorage.getItem("bootleague.token"))).toBeNull();
      expect(await familyPage.evaluate(() => sessionStorage.getItem("bootleague.token"))).toBeNull();

      // Sobrevive a recarga mediante cookie bootleague_session
      await familyPage.reload();
      await expect(familyPage.locator("#app")).toBeVisible();
      await expect(familyPage.locator("#accounts-panel-slot")).toBeHidden();

      // Admin revoca la cuenta en dos clics
      const rowToRevoke = accountsSlot.locator(".device-row", { hasText: "Familia E2E" }).first();
      await rowToRevoke.getByRole("button", { name: "Revocar" }).click();
      await rowToRevoke.getByRole("button", { name: "Confirmar revocación" }).click();
      await expect(accountsSlot.getByText(/revocada/i).first()).toBeVisible();

      // Al recargar, la cookie del familiar queda invalidada y vuelve al gate
      await familyPage.reload();
      await expect(familyPage.locator("#gate-panel")).toBeVisible();
      await expect(familyPage.locator("#app")).toBeHidden();
    } finally {
      await adminContext.close();
      await familyContext.close();
    }
  });

  test("cuando /v1/capabilities en admin expone publicOrigin, el enlace de invitación usa el dominio público y puerto sin edición manual", async ({
    browser,
    baseURL,
  }) => {
    const origin = baseURL ?? "http://127.0.0.1:8080";
    const configuredPublicOrigin = "https://bootleague.duckdns.org:8443";
    const adminContext = await browser.newContext({ baseURL: origin });
    const familyContext = await browser.newContext({ baseURL: origin });
    try {
      const adminPage = await adminContext.newPage();
      await adminPage.route("**/v1/capabilities", async (route) => {
        const response = await route.fetch();
        const body = await response.json();
        await route.fulfill({
          response,
          contentType: "application/json",
          body: JSON.stringify({ ...body, publicOrigin: configuredPublicOrigin }),
        });
      });

      await adminPage.goto("/");
      await adminPage.locator("#gate-manual-details summary").click();
      await adminPage.locator("#gate input[name=token]").fill(TOKEN);
      await adminPage.locator("#gate").getByRole("button", { name: "Entrar" }).click();
      await expect(adminPage.locator("#app")).toBeVisible();

      await adminPage.locator("#settings-open").click();
      const accountsSlot = adminPage.locator("#accounts-panel-slot");
      await expect(accountsSlot).toBeVisible();
      await accountsSlot.locator("input[name=name]").fill("Familia PublicOrigin");
      await accountsSlot.getByRole("button", { name: "Crear cuenta" }).click();
      await expect(accountsSlot.getByText("Familia PublicOrigin", { exact: true })).toBeVisible();

      const row = accountsSlot.locator(".device-row", { hasText: "Familia PublicOrigin" }).first();
      await row.getByRole("button", { name: "Crear invitación" }).click();

      const inviteUrlEl = accountsSlot.locator(".account-invite-url");
      await expect(inviteUrlEl).toBeVisible();
      const inviteUrl = (await inviteUrlEl.textContent())?.trim() ?? "";
      expect(inviteUrl.startsWith(`${configuredPublicOrigin}/#invite=`)).toBe(true);
      expect(inviteUrl.includes("?")).toBe(false);

      const originHint = accountsSlot.locator(".account-invite-origin");
      await expect(originHint).toHaveAttribute("data-origin-kind", "public");
      await expect(originHint).toContainText(configuredPublicOrigin);

      // Abrir el fragmento en el contexto familiar (contra la URL local de prueba) y canjear manualmente
      const fragment = inviteUrl.slice(configuredPublicOrigin.length);
      const familyPage = await familyContext.newPage();
      await familyPage.goto(`${origin}${fragment}`);
      await expect(familyPage.locator("#invite-panel")).toBeVisible();
      await expect(familyPage.locator("#app")).toBeHidden();
      await familyPage.locator("#invite-redeem-name").fill("Móvil Público");
      await familyPage.locator("#invite-redeem-submit").click();
      await expect(familyPage.locator("#app")).toBeVisible();
      await familyPage.reload();
      await expect(familyPage.locator("#app")).toBeVisible();
    } finally {
      await adminContext.close();
      await familyContext.close();
    }
  });
});
