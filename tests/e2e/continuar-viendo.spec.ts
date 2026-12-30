import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

const TOKEN = process.env.BOOTLEAGUE_TOKEN ?? "";
if (!TOKEN) throw new Error("Falta BOOTLEAGUE_TOKEN");
const ACE_GUARDAR = "d".repeat(40);
const CHANNEL_GUARDAR = "Continuar guardar e2e";
const ACE_OCULTO = "e".repeat(40);
const CHANNEL_OCULTO = "Continuar oculto e2e";
const ACE_A11Y = "f".repeat(40);
const CHANNEL_A11Y = "Continuar a11y e2e";

async function openGate(page: Page) {
  await page.goto("/");
  await page.evaluate(() => {
    sessionStorage.clear();
    localStorage.clear();
  });
  await page.goto("/");
  await expect(page.locator("#gate-manual-details")).toBeVisible();
}

async function login(page: Page) {
  await openGate(page);
  await page.locator("#gate-manual-details summary").click();
  await page.locator("#gate input[name=token]").fill(TOKEN);
  await page.locator("#gate").getByRole("button", { name: "Entrar" }).click();
  await expect(page.locator("#app")).toBeVisible();
}

async function openDrawer(page: Page, id: string) {
  const details = page.locator(id);
  if (!(await details.evaluate((el) => (el as HTMLDetailsElement).open))) {
    await details.locator("> summary").click();
  }
}

async function addChannel(page: Page, name: string, ace: string) {
  await page.locator("#settings-open").click();
  await openDrawer(page, "#add-drawer");
  const add = page.locator("#add");
  await add.locator('input[name="name"]').fill(name);
  await add.locator('input[name="ace"]').fill(ace);
  await add.getByRole("button", { name: "Añadir canal" }).click();
  await expect(page.locator("#add-error")).toContainText("Canal añadido");
  await page.locator("#settings-close").click();
}

async function waitPlaying(page: Page) {
  await page.waitForFunction(
    () => {
      const video = document.querySelector("video");
      if (!video) return false;
      return video.readyState >= 2 && !video.paused && video.currentTime > 0;
    },
    { timeout: 60_000 },
  );
}

async function signOut(page: Page) {
  await page.locator("#settings-open").click();
  await expect(page.locator("#settings-dialog")).toBeVisible();
  await openDrawer(page, "#session-drawer");
  await page.getByRole("button", { name: "Salir" }).click();
  await expect(page.locator("#gate-manual-details")).toBeVisible();
}

test("continuar viendo guarda el canal sin autoplay y limpia al cerrar sesión", async ({ page }) => {
  await login(page);
  await addChannel(page, CHANNEL_GUARDAR, ACE_GUARDAR);

  const play = page.locator(".channel-play", { hasText: CHANNEL_GUARDAR });
  await play.click();
  await waitPlaying(page);

  const saved = await page.evaluate(() => localStorage.getItem("bootleague.lastChannel"));
  expect(saved).toBeTruthy();
  const parsed = JSON.parse(saved!) as { channelId: string; sourceId: string };
  expect(parsed.channelId).toBeTruthy();
  expect(parsed.sourceId).toBeTruthy();

  await page.reload();
  await expect(page.locator("#app")).toBeVisible();
  await expect(page.locator("#app")).toHaveAttribute("data-player-layout", "idle");

  const continueBtn = page.locator("#continue-watching");
  await expect(continueBtn).toBeVisible();
  await expect(continueBtn).toContainText(`Continuar viendo: ${CHANNEL_GUARDAR}`);
  await expect(page.locator("video")).toHaveJSProperty("paused", true);

  await continueBtn.focus();
  await continueBtn.click();
  await waitPlaying(page);

  await signOut(page);
  const cleared = await page.evaluate(() => localStorage.getItem("bootleague.lastChannel"));
  expect(cleared).toBeNull();
});

test("oculta continuar viendo si el canal ya no existe", async ({ page }) => {
  await login(page);
  await addChannel(page, CHANNEL_OCULTO, ACE_OCULTO);
  await page.locator(".channel-play", { hasText: CHANNEL_OCULTO }).click();
  await waitPlaying(page);

  await page.evaluate(() => {
    const raw = localStorage.getItem("bootleague.lastChannel");
    if (!raw) return;
    const ref = JSON.parse(raw) as { channelId: string; sourceId: string };
    localStorage.setItem("bootleague.lastChannel", JSON.stringify({ ...ref, channelId: "00000000-0000-4000-8000-000000000099" }));
  });

  await page.reload();
  await expect(page.locator("#app")).toBeVisible();
  await expect(page.locator("#continue-watching")).toBeHidden();
});

test("continuar viendo pasa axe, queda fuera de #stage inerte y funciona con foco y teclado tras parar y tras recargar", async ({ page }) => {
  await login(page);
  await addChannel(page, CHANNEL_A11Y, ACE_A11Y);
  await page.locator(".channel-play", { hasText: CHANNEL_A11Y }).click();
  await waitPlaying(page);

  // Tras pulsar Parar el escenario vuelve a idle e inerte, pero #continue-watching sigue visible y activable con teclado
  await page.locator("#stop").click();
  await expect(page.locator("#app")).toHaveAttribute("data-player-layout", "idle");
  await expect(page.locator("#stage")).toHaveAttribute("inert", "");
  await expect(page.locator("#stage")).toHaveAttribute("aria-hidden", "true");

  const continueBtn = page.locator("#continue-watching");
  await expect(continueBtn).toBeVisible();
  await expect(continueBtn).toContainText(`Continuar viendo: ${CHANNEL_A11Y}`);

  const accessiblePlacement = await page.evaluate(() => {
    const stage = document.querySelector("#stage");
    const btn = document.querySelector("#continue-watching");
    if (!stage || !btn) return null;
    return {
      insideStage: stage.contains(btn),
      hasInertAncestor: Boolean(btn.closest("[inert]")),
    };
  });
  expect(accessiblePlacement).toEqual({ insideStage: false, hasInertAncestor: false });

  for (let i = 0; i < 40; i += 1) {
    if (await continueBtn.evaluate((el) => el === document.activeElement)) break;
    await page.keyboard.press("Tab");
  }
  await expect(continueBtn).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator("#app")).toHaveAttribute("data-player-layout", "active");
  await waitPlaying(page);

  await page.reload();
  await expect(continueBtn).toBeVisible();

  for (let i = 0; i < 40; i += 1) {
    if (await continueBtn.evaluate((el) => el === document.activeElement)) break;
    await page.keyboard.press("Tab");
  }
  await expect(continueBtn).toBeFocused();

  const a11y = await new AxeBuilder({ page }).include("main").analyze();
  expect(a11y.violations).toEqual([]);
});