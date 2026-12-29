import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

const TOKEN = process.env.BOOTLEAGUE_TOKEN ?? "";
if (!TOKEN) throw new Error("Falta BOOTLEAGUE_TOKEN");

test.describe("Fase 3: Vincular TV desde la PWA (Device Flow)", () => {
  test("un familiar con cookie PWA aprueba una TV con código Base32 y al revocar la cuenta la TV pierde acceso", async ({
    browser,
    baseURL,
    request,
  }) => {
    const origin = baseURL ?? "http://127.0.0.1:8080";
    // 1. Admin crea cuenta e invitación vía API
    const accRes = await request.post(`${origin}/v1/accounts`, {
      headers: { authorization: `Bearer ${TOKEN}` },
      data: { name: "Casa TV E2E" },
    });
    expect(accRes.status()).toBe(201);
    const { account } = await accRes.json() as { account: { id: string } };

    const invRes = await request.post(`${origin}/v1/accounts/${account.id}/invites`, {
      headers: { authorization: `Bearer ${TOKEN}` },
      data: {},
    });
    expect(invRes.status()).toBe(201);
    const { inviteFragment } = await invRes.json() as { inviteFragment: string };

    // 2. La TV solicita un código de 8 caracteres Base32
    const tvStart = await request.post(`${origin}/v1/device-flow/start`, {
      data: { deviceName: "Fire TV Salón" },
    });
    expect(tvStart.status()).toBe(201);
    const { userCode, pollSecret } = await tvStart.json() as { userCode: string; pollSecret: string };

    // 3. Familiar activa su acceso en la PWA y abre Ajustes > Vincular TV
    const familyContext = await browser.newContext({ baseURL: origin });
    try {
      const page = await familyContext.newPage();
      await page.goto(`${origin}/${inviteFragment}`);
      await expect(page.locator("#invite-panel")).toBeVisible();
      await page.locator("#invite-redeem-submit").click();
      await expect(page.locator("#app")).toBeVisible();

      await page.locator("#settings-open").click();
      await expect(page.locator("#link-tv-open")).toBeVisible();
      await page.locator("#link-tv-open").click();
      await expect(page.locator("#link-tv-dialog")).toBeVisible();

      const axe = await new AxeBuilder({ page }).analyze();
      expect(axe.violations).toEqual([]);

      await page.locator("#link-tv-code").fill(userCode.toLowerCase());
      await page.locator("#link-tv-name").fill("Tele del Salón");
      await page.locator("#link-tv-submit").click();
      await expect(page.locator("#link-tv-status")).toContainText("vinculada como lector");

      // 4. La TV hace poll y recibe su token de lector ligado a la cuenta
      const pollRes = await request.post(`${origin}/v1/device-flow/poll`, {
        data: { pollSecret },
      });
      expect(pollRes.status()).toBe(200);
      const polled = await pollRes.json() as { status: string; token: string; role: string; accountId: string };
      expect(polled.status).toBe("approved");
      expect(polled.role).toBe("lector");
      expect(polled.accountId).toBe(account.id);

      // 5. La TV puede acceder a /v1/catalog, pero NO a /v1/devices
      const tvCatalog = await request.get(`${origin}/v1/catalog`, {
        headers: { authorization: `Bearer ${polled.token}` },
      });
      expect(tvCatalog.status()).toBe(200);
      const tvAdmin = await request.get(`${origin}/v1/devices`, {
        headers: { authorization: `Bearer ${polled.token}` },
      });
      expect(tvAdmin.status()).toBe(403);

      // 6. Al revocar la cuenta, la TV pierde el acceso inmediatamente
      const rev = await request.delete(`${origin}/v1/accounts/${account.id}`, {
        headers: { authorization: `Bearer ${TOKEN}` },
      });
      expect(rev.status()).toBe(200);
      const tvRevoked = await request.get(`${origin}/v1/catalog`, {
        headers: { authorization: `Bearer ${polled.token}` },
      });
      expect(tvRevoked.status()).toBe(401);
    } finally {
      await familyContext.close();
    }
  });
});
