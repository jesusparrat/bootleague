import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

const TOKEN = process.env.BOOTLEAGUE_TOKEN ?? "";
if (!TOKEN) throw new Error("Falta BOOTLEAGUE_TOKEN");
const ACE_PRIMARY = "0123456789abcdef0123456789abcdef01234567";
const ACE_BACKUP = "abcdef0123456789abcdef0123456789abcdef01";
const CHANNEL = "Señal e2e";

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
  await expect(page.locator("#settings-open")).toBeVisible();
}

async function addChannelViaSettings(page: Page, name: string, ace: string, quality = "FHD") {
  await page.locator("#settings-open").click();
  await expect(page.locator("#settings-dialog")).toBeVisible();
  const addDrawer = page.locator("#add-drawer");
  if (!(await addDrawer.evaluate((el) => (el as HTMLDetailsElement).open))) {
    await addDrawer.locator("> summary").click();
  }
  const add = page.locator("#add");
  await add.locator('input[name="name"]').fill(name);
  await add.locator('input[name="ace"]').fill(ace);
  await add.locator('select[name="quality"]').selectOption(quality);
  await add.getByRole("button", { name: "Añadir canal" }).click();
  await expect(page.locator("#add-error")).toContainText("Canal añadido");
  await page.locator("#settings-close").click();
  await expect(page.locator("#settings-dialog")).toBeHidden();
}

test("la PWA reproduce el stream, permite elegir fuente y parar", async ({ page }) => {
  await login(page);

  await expect(page.locator("#app")).toHaveAttribute("data-player-layout", "idle");

  await addChannelViaSettings(page, CHANNEL, ACE_PRIMARY, "FHD");
  await addChannelViaSettings(page, CHANNEL, ACE_BACKUP, "HD");

  const play = page.locator(".channel-play", { hasText: CHANNEL });
  await expect(play).toBeVisible();
  await expect(play).toContainText("2 fuentes");
  await play.click();
  await expect(page.locator("#app")).toHaveAttribute("data-player-layout", "active");

  await expect(page.locator("#sources-wrap")).toBeVisible();
  await expect(page.locator(".source-chip")).toHaveCount(2);
  await expect(page.locator(".source-chip").nth(0)).toHaveAttribute("aria-pressed", "true");

  await page.waitForFunction(
    () => {
      const video = document.querySelector("video");
      if (!video) return false;
      return video.readyState >= 2 && !video.paused && video.currentTime > 0;
    },
    { timeout: 60_000 },
  );

  await expect(page.locator("#stage-overlay")).toBeHidden();
  await expect(page.locator("#stage-kicker")).toHaveText("En directo");
  await expect(page.locator("#fullscreen")).toBeVisible();

  const srcBeforeRebuffer = await page.locator("#video").evaluate((el) => {
    const v = el as HTMLVideoElement;
    return v.currentSrc || v.getAttribute("src") || "";
  });
  await page.locator("#video").evaluate((el) => {
    el.dispatchEvent(new Event("waiting"));
  });
  await expect(page.locator("#stage-overlay")).toBeVisible();
  await expect(page.locator("#stage-overlay")).toHaveAttribute("data-rebuffer", "true");
  await expect(page.locator("#overlay-rebuffer-pill")).toBeVisible();
  await expect(page.locator("#overlay-rebuffer-pill")).toHaveText("Esperando buffer...");
  await expect(page.locator("#overlay-next-source")).toBeHidden();
  const rebufferStyle = await page.locator("#stage-overlay").evaluate((el) => {
    const s = getComputedStyle(el);
    return { pointerEvents: s.pointerEvents, backgroundColor: s.backgroundColor, borderRadius: s.borderRadius };
  });
  expect(rebufferStyle.pointerEvents).toBe("none");
  expect(rebufferStyle.backgroundColor).not.toBe("rgba(6, 10, 9, 0.9)");
  const srcDuringRebuffer = await page.locator("#video").evaluate((el) => {
    const v = el as HTMLVideoElement;
    return v.currentSrc || v.getAttribute("src") || "";
  });
  expect(srcDuringRebuffer).toBe(srcBeforeRebuffer);
  await page.locator("#video").evaluate((el) => {
    el.dispatchEvent(new Event("playing"));
  });
  await expect(page.locator("#stage-overlay")).toBeHidden();

  await expect(page.locator("#sources-toggle")).toBeVisible();
  await expect(page.locator("#sources-panel")).toBeHidden();
  await page.locator("#sources-toggle").click();
  await expect(page.locator("#sources-panel")).toBeVisible();
  const targetChip = page.locator('.source-chip[aria-pressed="false"]');
  const targetQuality = await targetChip.locator(".quality-pill").innerText();
  await targetChip.click();
  await expect(page.locator("#sources-panel")).toBeHidden();
  await page.locator("#sources-toggle").click();
  const activeChip = page.locator('.source-chip[aria-pressed="true"]');
  await expect(activeChip).toHaveCount(1);
  await expect(activeChip.locator(".quality-pill")).toHaveText(targetQuality);
  await page.locator("#sources-toggle").click();
  await page.waitForFunction(
    () => {
      const video = document.querySelector("video");
      if (!video) return false;
      return video.readyState >= 2 && !video.paused && video.currentTime > 0;
    },
    { timeout: 60_000 },
  );

  await page.locator("#stop").click();
  await expect(page.locator("#app")).toHaveAttribute("data-player-layout", "idle");
  await expect(page.locator("#stop")).toBeDisabled();
  const focusInsideStage = await page.evaluate(() => {
    const stage = document.querySelector("#stage");
    return Boolean(stage && document.activeElement && stage.contains(document.activeElement));
  });
  expect(focusInsideStage).toBe(false);
});

const ALL_PALETTES = [
  { id: "noche-britanica", bg: "rgb(6, 19, 16)", meta: "#061310", bar: 3 },
  { id: "oled-puro", bg: "rgb(0, 0, 0)", meta: "#000000", bar: 1 },
  { id: "pizarra-nocturna", bg: "rgb(10, 18, 32)", meta: "#0A1220", bar: 2 },
  { id: "dia-de-grada", bg: "rgb(241, 239, 234)", meta: "#F1EFEA", bar: 4 },
  { id: "papel-deportivo", bg: "rgb(244, 237, 225)", meta: "#F4EDE1", bar: 5 },
  { id: "nube-fria", bg: "rgb(234, 240, 246)", meta: "#EAF0F6", bar: 3 },
] as const;

test("accesibilidad en acceso, reproductor, ajustes, los 6 temas y móvil 390 px", async ({ page }) => {
  await openGate(page);
  const gateA11y = await new AxeBuilder({ page }).include("#gate-panel").analyze();
  expect(gateA11y.violations).toEqual([]);

  await login(page);
  await addChannelViaSettings(page, "Canal con nombre muy largo para comprobar que la tipografía no desborda", ACE_PRIMARY, "FHD");

  await page.evaluate(async () => {
    await document.fonts.ready;
  });

  await page.locator("#settings-open").click();
  await expect(page.locator("#settings-dialog")).toBeVisible();
  const settingsA11y = await new AxeBuilder({ page }).include("#settings-dialog").analyze();
  expect(settingsA11y.violations).toEqual([]);
  await page.locator("#settings-close").click();

  for (const palette of ALL_PALETTES) {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.locator("#settings-open").click();
    await expect(page.locator("#settings-dialog")).toBeVisible();
    const sessionDrawer = page.locator("#session-drawer");
    if (!(await sessionDrawer.evaluate((el) => (el as HTMLDetailsElement).open))) {
      await sessionDrawer.locator("> summary").click();
    }
    await page.locator(`.theme-swatch[data-palette-id="${palette.id}"]`).click();
    await page.locator("#settings-close").click();

    await expect(page.locator("html")).toHaveAttribute("data-palette", palette.id);
    const metaColor = await page.locator('meta[name="theme-color"]').getAttribute("content");
    expect(metaColor?.toUpperCase()).toBe(palette.meta.toUpperCase());

    const bodyBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    expect(bodyBg).toBe(palette.bg);

    const bars = page.locator(".mark-cells i");
    await expect(bars).toHaveCount(5);
    for (let idx = 0; idx < 5; idx += 1) {
      await expect(bars.nth(idx)).toHaveCSS("height", idx + 1 === palette.bar ? "22px" : "12px");
    }

    const desktopA11y = await new AxeBuilder({ page }).include("main").analyze();
    expect(desktopA11y.violations).toEqual([]);
    const desktopOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    );
    expect(desktopOverflow).toBe(false);

    await page.setViewportSize({ width: 390, height: 844 });
    const mobileA11y = await new AxeBuilder({ page }).include("main").analyze();
    expect(mobileA11y.violations).toEqual([]);
    const mobileOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    );
    expect(mobileOverflow).toBe(false);
  }

  // Comprobar persistencia al recargar con tema guardado
  await page.reload();
  await expect(page.locator("#app")).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-palette", "nube-fria");
  const reloadedMeta = await page.locator('meta[name="theme-color"]').getAttribute("content");
  expect(reloadedMeta?.toUpperCase()).toBe("#EAF0F6");
  const reloadedBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  expect(reloadedBg).toBe("rgb(234, 240, 246)");
});
