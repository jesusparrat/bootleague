import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

const TOKEN = process.env.BOOTLEAGUE_TOKEN ?? "";
if (!TOKEN) throw new Error("Falta BOOTLEAGUE_TOKEN");

const ADMIN_DRAWER_IDS = [
  "#add-drawer",
  "#import-drawer",
  "#m3u-sources-drawer",
  "#manage-channels-drawer",
  "#catalog-check-drawer",
  "#diagnostics-drawer",
] as const;

const ALL_DRAWER_IDS = ["#session-drawer", ...ADMIN_DRAWER_IDS] as const;

async function loginAdmin(page: Page) {
  await page.goto("/");
  await page.locator("#gate-manual-details summary").click();
  await page.locator("#gate input[name=token]").fill(TOKEN);
  await page.locator("#gate").getByRole("button", { name: "Entrar" }).click();
  await expect(page.locator("#app")).toBeVisible();
}

async function assertNoHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth,
  );
  expect(overflow).toBe(false);
}

test.describe("Ajustes: jerarquía por roles, desplegables y scroll estable de diálogos", () => {
  test("roles en Ajustes: admin ve todo con desplegables cerrados, lector solo ve Vincular TV + Sesión y apariencia, y /v1/me fallido es fail-closed", async ({
    page,
  }) => {
    await loginAdmin(page);

    // Admin abre Ajustes: arriba visibles Vincular TV, Cuentas y Dispositivos; abajo 7 desplegables cerrados por defecto
    await page.locator("#settings-open").click();
    await expect(page.locator("#settings-dialog")).toBeVisible();
    await expect(page.locator("#link-tv-section")).toBeVisible();
    await expect(page.locator("#link-tv-open")).toBeVisible();
    await expect(page.locator("#accounts-panel-slot")).toBeVisible();
    await expect(page.locator("#devices-panel-slot")).toBeVisible();

    for (const id of ALL_DRAWER_IDS) {
      const drawer = page.locator(id);
      await expect(drawer).toBeVisible();
      const isOpen = await drawer.evaluate((el) => (el as HTMLDetailsElement).open);
      expect(isOpen).toBe(false);
    }

    // Respeta el estado abierto dejado por el usuario al cerrar y reabrir Ajustes en la misma sesión
    await expect(page.locator("#settings-title")).toHaveText("Ajustes y canales");
    await page.locator("#session-drawer > summary").click();
    await expect(page.locator("#theme-swatches")).toBeVisible();
    await expect(page.locator("#theme")).toBeHidden();
    await page.locator("#add-drawer > summary").click();
    await expect(page.locator("#add")).toBeVisible();
    await page.locator("#settings-close").click();
    await page.locator("#settings-open").click();
    expect(await page.locator("#session-drawer").evaluate((el) => (el as HTMLDetailsElement).open)).toBe(true);
    expect(await page.locator("#add-drawer").evaluate((el) => (el as HTMLDetailsElement).open)).toBe(true);
    await page.locator("#settings-close").click();

    // Degradación admin -> lector: oculta contenedores completos de administración incluidos sus <summary>
    await page.route("**/v1/me", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ role: "lector", deviceId: "dev-lector-roles" }),
      });
    });
    await page.reload();
    await expect(page.locator("#app")).toBeVisible();
    await page.locator("#settings-open").click();
    await expect(page.locator("#settings-title")).toHaveText("Ajustes");
    await expect(page.locator("#link-tv-section")).toBeVisible();
    await expect(page.locator("#link-tv-open")).toBeVisible();
    await expect(page.locator("#session-drawer")).toBeVisible();
    await expect(page.locator("#accounts-panel-slot")).toBeHidden();
    await expect(page.locator("#devices-panel-slot")).toBeHidden();
    for (const id of ADMIN_DRAWER_IDS) {
      await expect(page.locator(id)).toBeHidden();
      await expect(page.locator(`${id} > summary`)).toBeHidden();
    }
    await page.locator("#settings-close").click();

    // Fallo de /v1/me (500): comportamiento fail-closed mantiene ocultos todos los bloques admin y sus <summary>
    await page.unroute("**/v1/me");
    await page.route("**/v1/me", async (route) => {
      await route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "fallo" }) });
    });
    await page.reload();
    await expect(page.locator("#app")).toBeVisible({ timeout: 20_000 });
    await page.locator("#settings-open").click();
    await expect(page.locator("#session-drawer")).toBeVisible();
    await expect(page.locator("#accounts-panel-slot")).toBeHidden();
    await expect(page.locator("#devices-panel-slot")).toBeHidden();
    for (const id of ADMIN_DRAWER_IDS) {
      await expect(page.locator(id)).toBeHidden();
      await expect(page.locator(`${id} > summary`)).toBeHidden();
    }
    await page.locator("#settings-close").click();
  });

  test("scroll y foco en los 3 diálogos + Axe y sin overflow horizontal en 1440x900, 1280x720, 375x812 y 390x844", async ({
    page,
  }) => {
    const viewports = [
      { width: 1440, height: 900 },
      { width: 1280, height: 720 },
      { width: 375, height: 812 },
      { width: 390, height: 844 },
    ] as const;

    await page.setViewportSize({ width: 1280, height: 720 });
    await loginAdmin(page);

    // Crear un canal de prueba para poder probar también #channel-dialog
    const addRes = await page.evaluate(async (token) => {
      const res = await fetch("/v1/channels", {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          name: "Canal Scroll Test",
          group: "Pruebas",
          acestreamId: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          quality: "FHD",
        }),
      });
      return res.json() as Promise<{ channel: { id: string } }>;
    }, TOKEN);

    try {
      await page.reload();
      await expect(page.locator("#app")).toBeVisible();

      // Abrir Ajustes, expandir desplegables para forzar scroll en .settings-body
      const settingsOpen = page.locator("#settings-open");
      await settingsOpen.click();
      await expect(page.locator("#settings-dialog")).toBeVisible();

      await page.locator("#session-drawer > summary").click();
      await page.locator("#add-drawer > summary").click();
      await page.locator("#import-drawer > summary").click();
      await page.locator("#manage-channels-drawer > summary").click();

      // Verificar que .settings-body es el único contenedor desplazable y el <dialog> no hace scroll
      const scrollMetrics = await page.evaluate(() => {
        const dialog = document.querySelector<HTMLElement>("#settings-dialog")!;
        const body = dialog.querySelector<HTMLElement>(".settings-body")!;
        const dialogStyle = getComputedStyle(dialog);
        const bodyStyle = getComputedStyle(body);
        return {
          dialogOverflowY: dialogStyle.overflowY,
          dialogScrollTop: dialog.scrollTop,
          bodyOverflowY: bodyStyle.overflowY,
          bodyScrollHeight: body.scrollHeight,
          bodyClientHeight: body.clientHeight,
        };
      });
      expect(scrollMetrics.dialogOverflowY).toBe("hidden");
      expect(scrollMetrics.dialogScrollTop).toBe(0);
      expect(scrollMetrics.bodyOverflowY).toBe("auto");
      expect(scrollMetrics.bodyScrollHeight).toBeGreaterThan(scrollMetrics.bodyClientHeight);

      // Desplazar hasta el último bloque abierto y enfocar un input sin que el scroll salte a 0
      await page.evaluate(() => {
        const body = document.querySelector<HTMLElement>("#settings-dialog .settings-body")!;
        body.scrollTop = body.scrollHeight;
      });
      const scrolledBeforeFocus = await page.evaluate(
        () => document.querySelector<HTMLElement>("#settings-dialog .settings-body")!.scrollTop,
      );
      expect(scrolledBeforeFocus).toBeGreaterThan(100);

      const importGroupsInput = page.locator('#import-form input[name="groups"]');
      await importGroupsInput.click();
      await importGroupsInput.fill("Deportes");
      await expect(importGroupsInput).toBeFocused();
      const scrollAfterBottomFocus = await page.evaluate(() => ({
        dialogScrollTop: document.querySelector<HTMLElement>("#settings-dialog")!.scrollTop,
        bodyScrollTop: document.querySelector<HTMLElement>("#settings-dialog .settings-body")!.scrollTop,
      }));
      expect(scrollAfterBottomFocus.dialogScrollTop).toBe(0);
      expect(scrollAfterBottomFocus.bodyScrollTop).toBeGreaterThan(80);

      // Enfocar y escribir en el input de nombre de cuenta arriba sin bloquear scroll ni saltar mal
      const accountInput = page.locator('#accounts-panel-slot input[name="name"]');
      await accountInput.scrollIntoViewIfNeeded();
      await accountInput.click();
      await accountInput.fill("Familia Scroll");
      await expect(accountInput).toBeFocused();

      // Probar #channel-dialog (tercer diálogo compartido), cierre con Escape y restauración de foco
      const editChannelBtn = page.locator("#manage-channels-list").getByRole("button", { name: "Editar Canal Scroll Test" });
      await editChannelBtn.click();
      await expect(page.locator("#channel-dialog")).toBeVisible();
      const channelDialogLayout = await page.evaluate(() => {
        const dialog = document.querySelector<HTMLElement>("#channel-dialog")!;
        const body = dialog.querySelector<HTMLElement>(".settings-body")!;
        return {
          dialogDisplay: getComputedStyle(dialog).display,
          dialogOverflowY: getComputedStyle(dialog).overflowY,
          bodyOverflowY: getComputedStyle(body).overflowY,
        };
      });
      expect(channelDialogLayout.dialogDisplay).toBe("flex");
      expect(channelDialogLayout.dialogOverflowY).toBe("hidden");
      expect(channelDialogLayout.bodyOverflowY).toBe("auto");
      await page.keyboard.press("Escape");
      await expect(page.locator("#channel-dialog")).toBeHidden();
      await expect(editChannelBtn).toBeFocused();

      // Probar #link-tv-dialog (segundo diálogo compartido), cierre con Escape y restauración de foco
      const linkTvOpen = page.locator("#link-tv-open");
      await linkTvOpen.click();
      await expect(page.locator("#link-tv-dialog")).toBeVisible();
      const linkDialogLayout = await page.evaluate(() => {
        const dialog = document.querySelector<HTMLElement>("#link-tv-dialog")!;
        const body = dialog.querySelector<HTMLElement>(".settings-body")!;
        return {
          dialogDisplay: getComputedStyle(dialog).display,
          dialogOverflowY: getComputedStyle(dialog).overflowY,
          bodyOverflowY: getComputedStyle(body).overflowY,
        };
      });
      expect(linkDialogLayout.dialogDisplay).toBe("flex");
      expect(linkDialogLayout.dialogOverflowY).toBe("hidden");
      expect(linkDialogLayout.bodyOverflowY).toBe("auto");
      await page.keyboard.press("Escape");
      await expect(page.locator("#link-tv-dialog")).toBeHidden();
      await expect(linkTvOpen).toBeFocused();

      // Cerrar Ajustes con Escape y verificar restauración de foco en #settings-open
      await page.keyboard.press("Escape");
      await expect(page.locator("#settings-dialog")).toBeHidden();
      await expect(settingsOpen).toBeFocused();

      // Barrido Axe + sin overflow horizontal en los 4 viewports exigidos (con Ajustes abierto)
      for (const vp of viewports) {
        await page.setViewportSize(vp);
        await assertNoHorizontalOverflow(page);
        await settingsOpen.click();
        await expect(page.locator("#settings-dialog")).toBeVisible();
        const axe = await new AxeBuilder({ page }).include("#settings-dialog").analyze();
        expect(axe.violations).toEqual([]);
        await assertNoHorizontalOverflow(page);
        await page.locator("#settings-close").click();
        await expect(page.locator("#settings-dialog")).toBeHidden();
      }
    } finally {
      await page.evaluate(
        async ({ token, id }) => {
          await fetch(`/v1/channels/${id}`, {
            method: "DELETE",
            headers: { authorization: `Bearer ${token}` },
          });
        },
        { token: TOKEN, id: addRes.channel.id },
      );
    }
  });
});
