import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

const TOKEN = process.env.BOOTLEAGUE_TOKEN ?? "";
if (!TOKEN) throw new Error("Falta BOOTLEAGUE_TOKEN");

async function loginAdmin(page: Page) {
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

async function seedTaxonomyFixture(page: Page) {
  const synthChannels = [
    { name: "LaLiga Hypermotion 10", group: "LIGA", ace: "1000000000000000000000000000000000000001" },
    { name: "LaLiga Hypermotion M2", group: "LIGA", ace: "1000000000000000000000000000000000000002" },
    { name: "M+ LaLigaTV", group: "LIGA", ace: "1000000000000000000000000000000000000003" },
    { name: "M+ Liga De Campeones 4", group: "LIGA DE CAMPEONES", ace: "1000000000000000000000000000000000000004" },
    { name: "DAZN 1", group: "DAZN", ace: "1000000000000000000000000000000000000005" },
    { name: "DAZN 2", group: "DAZN", ace: "1000000000000000000000000000000000000006" },
    { name: "DAZN F1", group: "DAZN", ace: "1000000000000000000000000000000000000007" },
    { name: "Eurosport 4K", group: "Eurosport", ace: "1000000000000000000000000000000000000008" },
    { name: "Eurosport 1", group: "Eurosport", ace: "1000000000000000000000000000000000000009" },
    { name: "Eurosport 2", group: "Eurosport", ace: "1000000000000000000000000000000000000010" },
    { name: "M+ #Vamos", group: "TDT", ace: "1000000000000000000000000000000000000011" },
    { name: "M+ Deportes 4", group: "DEPORTES", ace: "1000000000000000000000000000000000000012" },
    { name: "La 1", group: "TDT", ace: "1000000000000000000000000000000000000013" },
    { name: "Canal Local 2", group: "Otros", ace: "1000000000000000000000000000000000000014" },
  ];

  // Fechas relativas al reloj actual en UTC para Hoy y Mañana (evitando depender del día fijo)
  const now = Date.now();
  const in2h = new Date(now + 2 * 60 * 60 * 1000).toISOString();
  const in3h = new Date(now + 3 * 60 * 60 * 1000).toISOString();
  const tomorrowIso = new Date(now + 26 * 60 * 60 * 1000).toISOString();

  await page.evaluate(
    async ({ token, channels, events }) => {
      const headers = {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      };
      for (const ch of channels) {
        await fetch("/v1/channels", {
          method: "POST",
          headers,
          body: JSON.stringify({
            name: ch.name,
            group: ch.group,
            acestreamId: ch.ace,
            quality: "FHD",
          }),
        });
      }
      await fetch("/v1/events/import", {
        method: "POST",
        headers,
        body: JSON.stringify({ source: "e2e-taxonomy", events }),
      });
    },
    {
      token: TOKEN,
      channels: synthChannels,
      events: [
        {
          sport: "other",
          competition: "Euroliga · J20",
          title: "Equipo A - Equipo B",
          startsAt: in2h,
          timeKnown: true,
          broadcasters: ["M+ Deportes 4"],
        },
        {
          sport: "nba",
          competition: "NBA",
          title: "Boston - Miami",
          startsAt: in3h,
          timeKnown: true,
          broadcasters: ["M+ #Vamos"],
        },
        {
          sport: "f1",
          competition: "Fórmula 1",
          title: "Clasificación GP",
          startsAt: tomorrowIso,
          timeKnown: true,
          broadcasters: ["DAZN F1"],
        },
        {
          sport: "motogp",
          competition: "MotoGP",
          title: "Carrera Sprint",
          startsAt: tomorrowIso,
          timeKnown: true,
          broadcasters: ["DAZN 1"],
        },
      ],
    },
  );
}

async function assertNoHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth,
  );
  expect(overflow).toBe(false);
}

test.describe("PR 2 Web: layout adaptativo, Admin dock, Agenda y taxonomía de Canales", () => {
  test.afterEach(async ({ page }) => {
    await clearCatalog(page);
  });

  test("escritorio 1440x900 y móvil 390x844: layout Opción A, identidad estable de #video, Admin dock sin IDs duplicados y roles", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginAdmin(page);
    await clearCatalog(page);
    await seedTaxonomyFixture(page);
    await page.reload();
    await expect(page.locator("#app")).toBeVisible();

    // 1) Escritorio idle: escenario colapsado, guía a ancho completo, Canales en rejilla
    await expect(page.locator("#app")).toHaveAttribute("data-player-layout", "idle");
    const idleMetrics = await page.evaluate(() => {
      const stage = document.querySelector<HTMLElement>("#stage")!;
      const desk = document.querySelector<HTMLElement>(".desk")!;
      return {
        stageHeight: stage.getBoundingClientRect().height,
        deskWidth: desk.getBoundingClientRect().width,
      };
    });
    expect(idleMetrics.stageHeight).toBe(0);
    expect(idleMetrics.deskWidth).toBeGreaterThan(1100);
    await assertNoHorizontalOverflow(page);

    // 2) Botón Admin en cabecera a ancho completo + reparenting único con modal Ajustes (sin IDs duplicados)
    await expect(page.locator(".mast-actions #tab-admin")).toBeVisible();
    await page.locator("#tab-admin").click();
    await expect(page.locator("#panel-admin")).toBeVisible();
    await expect(page.locator("#continue-watching")).toBeHidden();
    await expect(page.locator("#admin-panel-slot #admin-tools")).toBeVisible();
    const adminWidth = await page.evaluate(() => document.querySelector<HTMLElement>("#panel-admin")!.getBoundingClientRect().width);
    expect(adminWidth).toBeGreaterThan(1100);

    // Abrimos un desplegable y escribimos en un formulario dentro de la pestaña Admin
    await page.locator("#add-drawer > summary").click();
    const addNameInput = page.locator('#add input[name="name"]');
    await addNameInput.fill("Valor Persistente Admin");

    // Abrimos Ajustes: el mismo #admin-tools se reubica en #settings-admin-slot conservando estado y valores
    await page.locator("#settings-open").click();
    await expect(page.locator("#settings-dialog")).toBeVisible();
    await expect(page.locator("#settings-admin-slot #admin-tools")).toBeVisible();
    const duplicateCounts = await page.evaluate(() => ({
      adminTools: document.querySelectorAll("#admin-tools").length,
      addDrawer: document.querySelectorAll("#add-drawer").length,
      accounts: document.querySelectorAll("#accounts-panel-slot").length,
      devices: document.querySelectorAll("#devices-panel-slot").length,
    }));
    expect(duplicateCounts).toEqual({ adminTools: 1, addDrawer: 1, accounts: 1, devices: 1 });
    expect(await page.locator("#add-drawer").evaluate((el) => (el as HTMLDetailsElement).open)).toBe(true);
    await expect(addNameInput).toHaveValue("Valor Persistente Admin");

    // Cerrar con Escape devuelve #admin-tools a #admin-panel-slot y restaura foco a #settings-open
    await page.keyboard.press("Escape");
    await expect(page.locator("#settings-dialog")).toBeHidden();
    await expect(page.locator("#admin-panel-slot #admin-tools")).toBeVisible();
    await expect(page.locator("#settings-open")).toBeFocused();
    await expect(addNameInput).toHaveValue("Valor Persistente Admin");

    // 3) Reproducción real: identidad estable del nodo #video entre pestañas, Admin y Ajustes
    await page.locator("#tab-channels").click();
    await page.evaluate(() => {
      (window as unknown as { __bootVideoRef?: Element | null }).__bootVideoRef = document.querySelector("#video");
    });

    await page.locator(".channel-play", { hasText: "M+ LaLigaTV" }).click();
    await expect(page.locator("#app")).toHaveAttribute("data-player-layout", "active");
    await page.waitForFunction(
      () => {
        const video = document.querySelector("video");
        return Boolean(video && video.readyState >= 2 && !video.paused && video.currentTime > 0);
      },
      { timeout: 60_000 },
    );

    const activeDesktopMetrics = await page.evaluate(() => {
      const stage = document.querySelector<HTMLElement>("#stage")!;
      const desk = document.querySelector<HTMLElement>(".desk")!;
      return {
        stageWidth: stage.getBoundingClientRect().width,
        deskWidth: desk.getBoundingClientRect().width,
      };
    });
    expect(activeDesktopMetrics.stageWidth).toBeGreaterThan(600);
    expect(activeDesktopMetrics.deskWidth).toBeGreaterThanOrEqual(380);
    expect(activeDesktopMetrics.deskWidth).toBeLessThanOrEqual(480);

    // Cambiar a Agenda y luego a Admin: el reproductor se minimiza a la mini-barra superior
    // sin desmontar ni mover #video y Admin ocupa todo el ancho arriba
    await page.locator("#tab-agenda").click();
    await page.locator("#tab-admin").click();
    await expect(page.locator("#admin-mini-player")).toBeVisible();
    await expect(page.locator("#admin-mini-title")).toHaveText("M+ LaLigaTV");
    const adminDuringPlayback = await page.evaluate(() => ({
      stageHeight: document.querySelector<HTMLElement>("#stage")!.getBoundingClientRect().height,
      adminWidth: document.querySelector<HTMLElement>("#panel-admin")!.getBoundingClientRect().width,
    }));
    expect(adminDuringPlayback.stageHeight).toBe(0);
    expect(adminDuringPlayback.adminWidth).toBeGreaterThan(1000);

    // Volver al vídeo desde la mini-barra restaura el escenario sin perder #video
    await page.locator("#admin-mini-return").click();
    await expect(page.locator("#admin-mini-player")).toBeHidden();
    const returnedStageHeight = await page.evaluate(() => document.querySelector<HTMLElement>("#stage")!.getBoundingClientRect().height);
    expect(returnedStageHeight).toBeGreaterThan(250);

    // Ventana media de PC (850x950): el vídeo NO debe aplastarse a 35dvh ni perder relación 16:9
    await page.setViewportSize({ width: 850, height: 950 });
    await assertNoHorizontalOverflow(page);
    const mediumPcMetrics = await page.evaluate(() => {
      const frame = document.querySelector<HTMLElement>("#stage-frame")!.getBoundingClientRect();
      return {
        width: frame.width,
        height: frame.height,
        ratio: frame.height > 0 ? frame.width / frame.height : 0,
      };
    });
    expect(mediumPcMetrics.height).toBeGreaterThan(360);
    expect(mediumPcMetrics.ratio).toBeGreaterThan(1.6);
    expect(mediumPcMetrics.ratio).toBeLessThan(1.95);
    await page.setViewportSize({ width: 1440, height: 900 });

    // Abrir y cerrar Ajustes durante la reproducción
    await page.locator("#settings-open").click();
    await page.locator("#settings-close").click();

    const sameVideoAndParent = await page.evaluate(() => {
      const ref = (window as unknown as { __bootVideoRef?: Element | null }).__bootVideoRef;
      const current = document.querySelector("#video");
      return Boolean(ref && current && ref === current && current.parentElement?.id === "stage-frame");
    });
    expect(sameVideoAndParent).toBe(true);

    // 4) Móvil 390x844 en reproducción: sticky compacto <= 35% viewport + Parar visible
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator("#tab-channels").click();
    await assertNoHorizontalOverflow(page);
    const mobileActive = await page.evaluate(() => {
      const stage = document.querySelector<HTMLElement>("#stage")!;
      const stopBtn = document.querySelector<HTMLElement>("#stop")!;
      return {
        stageHeight: stage.getBoundingClientRect().height,
        stagePosition: getComputedStyle(stage).position,
        stopVisible: stopBtn.getBoundingClientRect().height >= 40,
      };
    });
    expect(mobileActive.stagePosition).toBe("sticky");
    expect(mobileActive.stageHeight).toBeLessThanOrEqual(844 * 0.36);
    expect(mobileActive.stopVisible).toBe(true);

    // Parar en móvil: vuelve a idle sin atrapar el foco dentro de #stage y conserva #video
    await page.locator("#stop").click();
    await expect(page.locator("#app")).toHaveAttribute("data-player-layout", "idle");
    const mobileIdle = await page.evaluate(() => {
      const stage = document.querySelector<HTMLElement>("#stage")!;
      const ref = (window as unknown as { __bootVideoRef?: Element | null }).__bootVideoRef;
      const current = document.querySelector("#video");
      return {
        stageHeight: stage.getBoundingClientRect().height,
        sameVideo: Boolean(ref && current && ref === current),
        focusInStage: Boolean(document.activeElement && stage.contains(document.activeElement)),
      };
    });
    expect(mobileIdle.stageHeight).toBe(0);
    expect(mobileIdle.sameVideo).toBe(true);
    expect(mobileIdle.focusInStage).toBe(false);
    await assertNoHorizontalOverflow(page);

    const mobileAdminAxe = await new AxeBuilder({ page }).include("main").analyze();
    expect(mobileAdminAxe.violations).toEqual([]);

    // 5) Lector público: no ve Admin ni puede abrir /?tab=admin por URL; pasa Axe en desktop y móvil
    await page.route("**/v1/me", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ role: "lector", deviceId: "dev-reader-e2e" }),
      });
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/?tab=admin");
    await expect(page.locator("#app")).toBeVisible();
    await expect(page.locator("#tab-admin")).toBeHidden();
    await expect(page.locator("#panel-admin")).toBeHidden();
    await expect(page.locator("#panel-channels")).toBeVisible();
    await expect(page).not.toHaveURL(/tab=admin/);

    const desktopReaderAxe = await new AxeBuilder({ page }).include("main").analyze();
    expect(desktopReaderAxe.violations).toEqual([]);
    await page.setViewportSize({ width: 390, height: 844 });
    const mobileReaderAxe = await new AxeBuilder({ page }).include("main").analyze();
    expect(mobileReaderAxe.violations).toEqual([]);
    await assertNoHorizontalOverflow(page);
  });

  test("Canales y Agenda: taxonomía, Más diales (N), Favoritos, búsqueda, matching completo y filtros de Agenda", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginAdmin(page);
    await clearCatalog(page);
    await seedTaxonomyFixture(page);
    await page.reload();
    await expect(page.locator("#app")).toBeVisible();

    // Sin favoritos, el chip Favoritos no aparece
    await expect(page.locator('#groups button[data-category="favorites"]')).toHaveCount(0);

    // 4 canales secundarios plegados: Hypermotion 10, Hypermotion M2, Campeones 4, M+ Deportes 4
    await expect(page.locator("#channels-more-btn")).toBeVisible();
    await expect(page.locator("#channels-more-btn")).toHaveText("Mostrar 4 canales más");
    await expect(page.locator("#channels-more-btn")).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator(".channel-play", { hasText: "DAZN 1" })).toBeVisible();
    await expect(page.locator(".channel-play", { hasText: "DAZN 2" })).toBeVisible();
    await expect(page.locator(".channel-play", { hasText: "Canal Local 2" })).toBeVisible();
    await expect(page.locator(".channel-play", { hasText: "LaLiga Hypermotion 10" })).toHaveCount(0);

    // TDT solo incluye La 1 (M+ #Vamos queda fuera de TDT)
    await page.locator('#groups button[data-category="tdt"]').click();
    await expect(page.locator("#channels .channel-name")).toHaveText(["La 1"]);

    // Motor incluye DAZN F1 aunque su grupo M3U fuera DAZN
    await page.locator('#groups button[data-category="motor"]').click();
    await expect(page.locator("#channels .channel-name")).toHaveText(["DAZN F1"]);

    // Eurosport dedicado ordena Eurosport 1 y 2 antes que Eurosport 4K
    await page.locator('#groups button[data-category="eurosport"]').click();
    const eurosportNames = await page.locator("#channels .channel-name").allTextContents();
    expect(eurosportNames.indexOf("Eurosport 1")).toBeLessThan(eurosportNames.indexOf("Eurosport 4K"));
    expect(eurosportNames.indexOf("Eurosport 2")).toBeLessThan(eurosportNames.indexOf("Eurosport 4K"));

    // Multideporte incluye M+ #Vamos y también DAZN 1/2 por multi-categoría + subfiltros discretos
    await page.locator('#groups button[data-category="multisport"]').click();
    const multisportNames = await page.locator("#channels .channel-name").allTextContents();
    expect(multisportNames).toContain("M+ #Vamos");
    expect(multisportNames).toContain("DAZN 1");
    await expect(page.locator("#channel-subgroups")).toBeVisible();
    await page.locator('#channel-subgroups button[data-subcategory="dazn"]').click();
    await expect(page.locator("#channels .channel-name")).toHaveText(["DAZN 1", "DAZN 2"]);

    // Volver a Todos y expandir Mostrar más diales (4)
    await page.locator('#groups button[data-category="all"]').click();
    await page.locator("#channels-more-btn").click();
    await expect(page.locator("#channels-more-btn")).toHaveAttribute("aria-expanded", "true");
    await expect(page.locator(".channel-play", { hasText: "M+ Deportes 4" })).toBeVisible();

    // Marcar M+ Deportes 4 como favorito y volver a plegar: Favoritos aparece y muestra el secundario
    await page.getByRole("button", { name: "Añadir M+ Deportes 4 a favoritos" }).click();
    await page.locator("#channels-more-btn").click();
    await expect(page.locator('#groups button[data-category="favorites"]')).toBeVisible();
    await page.locator('#groups button[data-category="favorites"]').click();
    await expect(page.locator("#channels .channel-name")).toHaveText(["M+ Deportes 4"]);

    // Quitar de favoritos y comprobar que la lupa despliega la búsqueda y revela un canal secundario plegado
    await page.getByRole("button", { name: "Quitar M+ Deportes 4 de favoritos" }).click();
    await expect(page.locator('#groups button[data-category="favorites"]')).toHaveCount(0);
    await expect(page.locator("#search-box")).toBeHidden();
    await page.locator("#search-toggle").click();
    await expect(page.locator("#search-box")).toBeVisible();
    await page.locator("#search").fill("Hypermotion 10");
    await expect(page.locator("#channels .channel-name")).toHaveText(["LaLiga Hypermotion 10"]);
    await page.locator("#search-clear").click();
    await expect(page.locator("#search-box")).toBeHidden();

    // Filtrar por categoría en Canales y cambiar a Agenda: la URL queda limpia sin category=
    await page.locator('#groups button[data-category="football"]').click();
    await expect(page).toHaveURL(/category=football/);

    // Agenda: solo Hoy | Mañana (sin Todos, sin Ver terminados, sin Limpiar, sin deportes vacíos)
    await page.locator("#tab-agenda").click();
    await expect(page).not.toHaveURL(/category=/);
    await expect(page.locator("#agenda-day-chips button")).toHaveCount(2);
    await expect(page.locator('#agenda-day-chips button[data-day="today"]')).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("#agenda-show-finished")).toHaveCount(0);
    await expect(page.locator("#agenda-filter-clear")).toHaveCount(0);
    // Sin deporte elegido, los sub-chips de competición están ocultos y Motor (0 hoy) no aparece
    await expect(page.locator("#agenda-competition-chips")).toBeHidden();
    await expect(page.locator('#agenda-sport-chips button[data-sport-group="motor"]')).toHaveCount(0);

    await page.locator('#agenda-sport-chips button[data-sport-group="basketball"]').click();
    await expect(page.locator(".agenda-item")).toHaveCount(2);
    await expect(page.locator("#agenda-competition-chips")).toBeVisible();
    await expect(page.locator(".agenda-item", { hasText: "Equipo A - Equipo B" }).getByRole("button", { name: "Ver en M+ Deportes 4" })).toBeVisible();
    // Sin línea "Emisoras:" duplicada cuando hay canal coincidente y sin "(Madrid)" en Hoy
    await expect(page.locator(".agenda-item .agenda-broadcasters")).toHaveCount(0);
    const metaText = await page.locator(".agenda-item .agenda-meta").first().textContent();
    expect(metaText ?? "").not.toContain("(Madrid)");

    // Filtrar por subchip Euroliga
    await page.locator('#agenda-competition-chips button[data-competition="euroliga"]').click();
    await expect(page.locator(".agenda-item")).toHaveCount(1);
    await expect(page.locator(".agenda-item")).toContainText("Equipo A - Equipo B");

    // Mañana + Motor agrupa F1 y MotoGP
    await page.locator('#agenda-day-chips button[data-day="tomorrow"]').click();
    await page.locator('#agenda-sport-chips button[data-sport-group="motor"]').click();
    await expect(page.locator(".agenda-item")).toHaveCount(2);
    await expect(page.locator('#agenda-competition-chips button[data-competition="f1"]')).toBeVisible();
    await expect(page.locator('#agenda-competition-chips button[data-competition="motogp"]')).toBeVisible();
  });
});
