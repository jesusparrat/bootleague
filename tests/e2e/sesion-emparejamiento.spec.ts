import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

const TOKEN = process.env.BOOTLEAGUE_TOKEN ?? "";
if (!TOKEN) throw new Error("Falta BOOTLEAGUE_TOKEN");

const TOKEN_KEY = "bootleague.token";

async function openGate(page: Page) {
  await page.goto("/");
  await page.evaluate(() => {
    sessionStorage.clear();
    localStorage.clear();
  });
  await page.goto("/");
  await expect(page.locator("#pair-redeem-form")).toBeVisible();
}

async function openManualGate(page: Page) {
  const details = page.locator("#gate-manual-details");
  if (!(await details.evaluate((el) => (el as HTMLDetailsElement).open))) {
    await details.locator("summary").click();
  }
  await expect(page.locator("#gate")).toBeVisible();
}

async function enter(page: Page, remember = true) {
  await openManualGate(page);
  await page.locator("#gate input[name=token]").fill(TOKEN);
  const box = page.locator('#gate input[name="remember"]');
  if ((await box.isChecked()) !== remember) await box.setChecked(remember);
  await page.locator("#gate").getByRole("button", { name: "Entrar" }).click();
  await expect(page.locator("#app")).toBeVisible();
}

async function clearEvents(page: Page) {
  await page.evaluate(async (token) => {
    const auth = { authorization: `Bearer ${token}` };
    const res = await fetch("/v1/catalog", { headers: auth });
    if (!res.ok) return;
    const catalog = await res.json() as { events: { id: string }[] };
    for (const ev of catalog.events) {
      await fetch(`/v1/events/${ev.id}`, { method: "DELETE", headers: auth });
    }
  }, TOKEN);
}

async function expectNoOverflow(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  expect(overflow).toBe(false);
}

async function sweepAxe(page: Page, canToggleTheme = true) {
  const dark = await new AxeBuilder({ page }).analyze();
  expect(dark.violations).toEqual([]);

  if (canToggleTheme) {
    await page.locator("#settings-open").click();
    await page.locator("#theme").click();
    await page.locator("#settings-close").click();
    const light = await new AxeBuilder({ page }).analyze();
    expect(light.violations).toEqual([]);
  }

  await page.setViewportSize({ width: 390, height: 844 });
  const mobile = await new AxeBuilder({ page }).analyze();
  expect(mobile.violations).toEqual([]);
  await expectNoOverflow(page);

  await page.setViewportSize({ width: 1280, height: 720 });
  if (canToggleTheme) {
    await page.locator("#settings-open").click();
    await page.locator("#theme").click();
    await page.locator("#settings-close").click();
  }
}

test.describe("Sesión recordada, Agenda vacía y emparejamiento", () => {
  test("recordar en este dispositivo sobrevive a una recarga y Salir limpia todo", async ({ page }) => {
    await openGate(page);
    await openManualGate(page);
    await expect(page.locator('#gate input[name="remember"]')).toBeChecked();
    await enter(page, true);

    expect(await page.evaluate((k) => localStorage.getItem(k), TOKEN_KEY)).toBe(TOKEN);
    expect(await page.evaluate((k) => sessionStorage.getItem(k), TOKEN_KEY)).toBeNull();

    // Simula cerrar y reabrir la PWA: sessionStorage vacío, localStorage intacto.
    await page.evaluate(() => sessionStorage.clear());
    await page.reload();
    await expect(page.locator("#app")).toBeVisible();
    await expect(page.locator("#gate-panel")).toBeHidden();

    const clearAuth = page.waitForRequest((req) => req.url().endsWith("/v1/hls/auth") && req.method() === "DELETE");
    await page.locator("#settings-open").click();
    await page.getByRole("button", { name: "Salir" }).click();
    await clearAuth;
    await expect(page.locator("#pair-redeem-form")).toBeVisible();
    expect(await page.evaluate((k) => localStorage.getItem(k), TOKEN_KEY)).toBeNull();
    expect(await page.evaluate((k) => sessionStorage.getItem(k), TOKEN_KEY)).toBeNull();

    await page.reload();
    await expect(page.locator("#pair-redeem-form")).toBeVisible();
  });

  test("sin recordar usa sessionStorage y no deja nada en localStorage", async ({ page }) => {
    await openGate(page);
    await enter(page, false);
    expect(await page.evaluate((k) => sessionStorage.getItem(k), TOKEN_KEY)).toBe(TOKEN);
    expect(await page.evaluate((k) => localStorage.getItem(k), TOKEN_KEY)).toBeNull();
  });

  test("la pestaña Agenda se oculta con 0 eventos y aparece al añadir el primero", async ({ page }) => {
    await openGate(page);
    await enter(page);
    await clearEvents(page);
    await page.reload();
    await expect(page.locator("#app")).toBeVisible();

    await expect(page.locator("#tab-agenda")).toBeHidden();
    await expect(page.getByRole("button", { name: "Añadir evento" })).toBeVisible();

    await page.getByRole("button", { name: "Añadir evento" }).click();
    await expect(page.locator("#panel-agenda")).toBeVisible();
    const form = page.locator("#agenda-create-form");
    await form.locator('select[name="sport"]').selectOption("f1");
    await form.locator('input[name="competition"]').fill("Fórmula 1");
    await form.locator('input[name="title"]').fill("Primer evento");
    const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    await form.locator('input[name="date"]').fill(tomorrow);
    await form.locator('input[name="time"]').fill("20:00");
    await form.getByRole("button", { name: "Guardar evento" }).click();
    await expect(page.locator("#agenda-create-status")).toContainText("Evento guardado");

    await expect(page.locator("#tab-agenda")).toBeVisible();
    await page.locator("#tab-channels").click();
    await expect(page.locator("#tab-agenda")).toBeVisible();
    await expect(page.getByRole("button", { name: "Añadir evento" })).toBeHidden();

    await clearEvents(page);
  });

  test("vincular dispositivo muestra el código, cuenta atrás y copia", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.route("**/v1/pairing", async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      expect(route.request().headers().authorization).toBe(`Bearer ${TOKEN}`);
      await route.fulfill({
        status: 201,
        contentType: "application/json",
        body: JSON.stringify({ code: "123456", expiresAt: new Date(Date.now() + 5 * 60_000).toISOString() }),
      });
    });
    await openGate(page);
    await enter(page);

    await page.locator("#settings-open").click();
    await expect(page.locator("#diagnostics-panel")).toContainText("Sin incidentes recientes.");
    await page.getByRole("button", { name: "Vincular dispositivo" }).click();
    await expect(page.locator("#pair-dialog")).toBeVisible();
    await expect(page.locator("#pair-code")).toHaveText("123456");
    await expect(page.locator("#pair-countdown")).toContainText(/Caduca en [45]:\d\d/);

    await page.getByRole("button", { name: "Copiar código" }).click();
    await expect(page.locator("#pair-status")).toContainText("copiado");
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("123456");

    const a11y = await new AxeBuilder({ page }).analyze();
    expect(a11y.violations).toEqual([]);

    await page.locator("#pair-close").click();
    await expect(page.locator("#pair-dialog")).toBeHidden();
    await page.locator("#settings-close").click();
  });

  test("canjear un código de 6 dígitos entra y muestra errores 400, 401 y 429", async ({ page }) => {
    const answers: { status: number; body: unknown }[] = [
      { status: 400, body: { error: "invalid_code" } },
      { status: 401, body: { error: "pairing_invalid_or_expired" } },
      { status: 429, body: { error: "too_many_attempts" } },
      { status: 200, body: { token: TOKEN } },
    ];
    const redeemedPayloads: unknown[] = [];
    await page.route("**/v1/pairing/redeem", async (route) => {
      try {
        redeemedPayloads.push(route.request().postDataJSON());
      } catch {
        redeemedPayloads.push(null);
      }
      const next = answers.shift() ?? { status: 401, body: { error: "pairing_invalid_or_expired" } };
      await route.fulfill({ status: next.status, contentType: "application/json", body: JSON.stringify(next.body) });
    });

    await openGate(page);
    const form = page.locator("#pair-redeem-form");
    const nameInput = form.locator('input[name="name"]');
    await expect(nameInput).toBeVisible();
    expect((await nameInput.inputValue()).length).toBeGreaterThan(0);
    await nameInput.fill("Mi portátil E2E");

    const submit = async (code: string) => {
      await form.locator('input[name="code"]').fill(code);
      await form.getByRole("button", { name: "Canjear código" }).click();
    };

    await submit("000000");
    await expect(page.locator("#pair-redeem-error")).toContainText("6 dígitos");
    await submit("111111");
    await expect(page.locator("#pair-redeem-error")).toContainText("caducado");
    await submit("222222");
    await expect(page.locator("#pair-redeem-error")).toContainText("Demasiados intentos");

    await submit("333333");
    await expect(page.locator("#app")).toBeVisible();
    expect(await page.evaluate((k) => localStorage.getItem(k), TOKEN_KEY)).toBe(TOKEN);
    expect(redeemedPayloads.at(-1)).toEqual({ code: "333333", name: "Mi portátil E2E" });
  });

  test("panel de dispositivos solo visible para admin y Ajustes gestiona scroll lock y foco", async ({ page }) => {
    await page.route("**/v1/devices", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          devices: [
            {
              id: "dev-admin-1",
              name: "Salón Admin",
              role: "admin",
              createdAt: "2026-12-26T10:00:00.000Z",
              lastSeenAt: "2026-12-26T10:05:00.000Z",
              revokedAt: null,
            },
          ],
        }),
      });
    });

    await openGate(page);
    await enter(page);

    const settingsOpen = page.locator("#settings-open");
    await settingsOpen.click();
    await expect(page.locator("html")).toHaveClass(/modal-open/);
    await expect(page.locator("#devices-panel-slot")).toBeVisible();
    await expect(page.locator("#devices-panel-slot .devices-panel")).toBeVisible();
    await expect(page.locator("#devices-panel-slot")).toContainText("Salón Admin");

    await page.locator("#settings-close").click();
    await expect(page.locator("html")).not.toHaveClass(/modal-open/);
    await expect(settingsOpen).toBeFocused();

    // Para lector el slot debe permanecer oculto y vacío.
    await page.route("**/v1/me", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ role: "lector", deviceId: "dev-lector-1" }),
      });
    });
    await page.reload();
    await expect(page.locator("#app")).toBeVisible();
    await page.locator("#settings-open").click();
    await expect(page.locator("#devices-panel-slot")).toBeHidden();
    expect(await page.locator("#devices-panel-slot").innerHTML()).toBe("");
    await page.locator("#settings-close").click();
  });

  test("arranca en oscuro por defecto, cabecera en 1 fila y axe limpio", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "light" });
    await openGate(page);
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await openManualGate(page);
    await sweepAxe(page, false);

    await enter(page);
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await page.setViewportSize({ width: 390, height: 844 });
    const headerFitsOneRow = await page.evaluate(() => {
      const mark = document.querySelector(".mark")?.getBoundingClientRect();
      const settings = document.querySelector("#settings-open")?.getBoundingClientRect();
      if (!mark || !settings) return false;
      const markMid = mark.top + mark.height / 2;
      const settingsMid = settings.top + settings.height / 2;
      return Math.abs(markMid - settingsMid) < 16;
    });
    expect(headerFitsOneRow).toBe(true);
    await page.setViewportSize({ width: 1280, height: 720 });
    await sweepAxe(page, true);
  });
});
