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
  await expect(page.locator("#gate-manual-details")).toBeVisible();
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

async function openSessionDrawer(page: Page) {
  const drawer = page.locator("#session-drawer");
  if (!(await drawer.evaluate((el) => (el as HTMLDetailsElement).open))) {
    await drawer.locator("> summary").click();
  }
}

async function sweepAxe(page: Page, canToggleTheme = true) {
  const dark = await new AxeBuilder({ page }).analyze();
  expect(dark.violations).toEqual([]);

  if (canToggleTheme) {
    await page.locator("#settings-open").click();
    await openSessionDrawer(page);
    await page.locator('#theme-swatches button[data-palette-id="dia-de-grada"]').click();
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
    await openSessionDrawer(page);
    await page.locator('#theme-swatches button[data-palette-id="noche-britanica"]').click();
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
    await openSessionDrawer(page);
    await page.getByRole("button", { name: "Salir" }).click();
    await clearAuth;
    await expect(page.locator("#gate-manual-details")).toBeVisible();
    expect(await page.evaluate((k) => localStorage.getItem(k), TOKEN_KEY)).toBeNull();
    expect(await page.evaluate((k) => sessionStorage.getItem(k), TOKEN_KEY)).toBeNull();

    await page.reload();
    await expect(page.locator("#gate-manual-details")).toBeVisible();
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

  test("en modo público (GET /v1/capabilities) oculta clave manual y 6 dígitos e ignora parámetros legacy ?pair/#pair", async ({ page }) => {
    let legacyRedeemCalls = 0;
    await page.route("**/v1/capabilities", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        headers: { "cache-control": "no-store" },
        body: JSON.stringify({
          ingress: "public",
          inviteRedeem: true,
          deviceFlow: true,
          manualLogin: false,
          legacyPairing: false,
        }),
      });
    });
    await page.route("**/v1/pairing/**", async (route) => {
      legacyRedeemCalls += 1;
      await route.fulfill({ status: 404, body: JSON.stringify({ error: "No existe." }) });
    });

    await page.goto("/?pair=123456");
    await expect(page.locator("#gate-panel")).toBeVisible();
    await expect(page.locator("#gate-public-note")).toBeVisible();
    await expect(page.locator("#gate-manual-details")).toBeHidden();
    await expect(page.locator("#pair-redeem-form")).toHaveCount(0);
    expect(legacyRedeemCalls).toBe(0);

    await page.goto("/#pair=654321");
    await expect(page.locator("#gate-public-note")).toBeVisible();
    await expect(page.locator("#gate-manual-details")).toBeHidden();
    expect(legacyRedeemCalls).toBe(0);

    const a11y = await new AxeBuilder({ page }).analyze();
    expect(a11y.violations).toEqual([]);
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

  test("revocar una cuenta la mueve a Revocadas plegada y purgarla en dos pasos la elimina definitivamente", async ({ page }) => {
    await openGate(page);
    await enter(page);
    await page.locator("#settings-open").click();

    const accountsPanel = page.locator("#accounts-panel-slot .accounts-panel");
    await expect(accountsPanel).toBeVisible();
    await accountsPanel.locator('input[name="name"]').fill("Cuenta Temporal E2E");
    await accountsPanel.getByRole("button", { name: "Crear cuenta" }).click();
    await expect(accountsPanel).toContainText("Cuenta Temporal E2E");

    // Revocar en dos pasos.
    const row = accountsPanel.locator(".devices-list > li", { hasText: "Cuenta Temporal E2E" });
    await row.getByRole("button", { name: "Revocar" }).click();
    await row.getByRole("button", { name: "Confirmar revocación" }).click();

    // Pasa a sección <details class="revoked-section"> plegada con contador.
    const revokedSection = accountsPanel.locator(".revoked-section");
    await expect(revokedSection).toBeVisible();
    await expect(revokedSection).not.toHaveAttribute("open", "");
    await expect(revokedSection.locator(".revoked-summary")).toContainText("Revocadas (");

    // Expandir y purgar en dos pasos.
    await revokedSection.locator(".revoked-summary").click();
    const revokedRow = revokedSection.locator(".revoked-list > li", { hasText: "Cuenta Temporal E2E" });
    await expect(revokedRow).toBeVisible();
    await revokedRow.getByRole("button", { name: "Eliminar definitivamente" }).click();
    await revokedRow.getByRole("button", { name: "Confirmar eliminación" }).click();
    await expect(accountsPanel).toContainText("eliminada definitivamente");
    await expect(accountsPanel.locator("li", { hasText: "Cuenta Temporal E2E" })).toHaveCount(0);

    const a11y = await new AxeBuilder({ page }).analyze();
    expect(a11y.violations).toEqual([]);
    await page.locator("#settings-close").click();
  });

  test("persiste pestaña y filtro en la URL (recarga, atrás/adelante, enlace compartido) sin tokens y axe limpio en 375 px", async ({ page }) => {
    await openGate(page);
    await enter(page);

    // Sembrar dos grupos y un evento futuro en Agenda para comprobar filtros y pestaña.
    const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    const createdIds = await page.evaluate(async ({ token, startsAt }) => {
      const auth = { authorization: `Bearer ${token}`, "content-type": "application/json" };
      const ch1 = await fetch("/v1/channels", {
        method: "POST",
        headers: auth,
        body: JSON.stringify({ name: "Canal URL A", group: "Motor", acestreamId: "7777777777777777777777777777777777777777" }),
      }).then((r) => r.json()) as { channel: { id: string } };
      const ch2 = await fetch("/v1/channels", {
        method: "POST",
        headers: auth,
        body: JSON.stringify({ name: "Canal URL B", group: "Tenis", acestreamId: "8888888888888888888888888888888888888888" }),
      }).then((r) => r.json()) as { channel: { id: string } };
      const ev = await fetch("/v1/events", {
        method: "POST",
        headers: auth,
        body: JSON.stringify({
          sport: "f1",
          competition: "F1",
          title: "GP Prueba URL",
          startsAt,
          timeKnown: true,
          broadcasters: ["Canal URL A"],
          source: "manual",
          confidence: "confirmed",
        }),
      }).then((r) => r.json()) as { event: { id: string } };
      return { channels: [ch1.channel.id, ch2.channel.id], eventId: ev.event.id };
    }, { token: TOKEN, startsAt: tomorrow });

    try {
      await page.reload();
      await expect(page.locator("#app")).toBeVisible();

      // Seleccionar categoría "Motor" actualiza la URL y sobrevive a recarga.
      await page.locator("#groups button", { hasText: "Motor" }).click();
      await expect(page).toHaveURL(/category=motor/);
      expect(page.url().includes(TOKEN)).toBe(false);

      await page.reload();
      await expect(page.locator("#groups button", { hasText: "Motor" })).toHaveAttribute("aria-pressed", "true");

      // Cambiar a pestaña Agenda actualiza ?tab=agenda y Atrás vuelve a Canales con category=motor.
      await page.locator("#tab-agenda").click();
      await expect(page).toHaveURL(/tab=agenda/);
      await expect(page.locator("#panel-agenda")).toBeVisible();

      await page.goBack();
      await expect(page.locator("#panel-channels")).toBeVisible();
      await expect(page.locator("#groups button", { hasText: "Motor" })).toHaveAttribute("aria-pressed", "true");

      await page.goForward();
      await expect(page.locator("#panel-agenda")).toBeVisible();

      // Enlace antiguo compartido directo a Agenda filtrada por ?day=tomorrow&sport=f1 (retrocompatibilidad sin #agenda-show-finished).
      await page.goto("/?tab=agenda&day=tomorrow&sport=f1");
      await expect(page.locator("#panel-agenda")).toBeVisible();
      await expect(page.locator('#agenda-day-chips button[data-day="tomorrow"]')).toHaveAttribute("aria-pressed", "true");
      await expect(page.locator('#agenda-sport-chips button[data-sport-group="motor"]')).toHaveAttribute("aria-pressed", "true");
      await expect(page.locator("#agenda-show-finished")).toHaveCount(0);

      // Verificación Axe en 375 px móvil (oscuro y claro).
      await page.setViewportSize({ width: 375, height: 812 });
      const dark375 = await new AxeBuilder({ page }).analyze();
      expect(dark375.violations).toEqual([]);
      await expectNoOverflow(page);
      await page.locator("#settings-open").click();
      await openSessionDrawer(page);
      await page.locator('#theme-swatches button[data-palette-id="dia-de-grada"]').click();
      await page.locator("#settings-close").click();
      const light375 = await new AxeBuilder({ page }).analyze();
      expect(light375.violations).toEqual([]);
      await page.locator("#settings-open").click();
      await openSessionDrawer(page);
      await page.locator('#theme-swatches button[data-palette-id="noche-britanica"]').click();
      await page.locator("#settings-close").click();
      await page.setViewportSize({ width: 1280, height: 720 });
    } finally {
      await page.evaluate(async ({ token, ids }) => {
        const auth = { authorization: `Bearer ${token}` };
        await fetch(`/v1/events/${ids.eventId}`, { method: "DELETE", headers: auth });
        for (const id of ids.channels) {
          await fetch(`/v1/channels/${id}`, { method: "DELETE", headers: auth });
        }
      }, { token: TOKEN, ids: createdIds });
    }
  });
});
