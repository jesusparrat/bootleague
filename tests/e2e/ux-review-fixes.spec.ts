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

async function seedUxFixture(page: Page) {
  const now = Date.now();
  const in1h = new Date(now + 60 * 60 * 1000).toISOString();
  const in2h = new Date(now + 2 * 60 * 60 * 1000).toISOString();
  const in3h = new Date(now + 3 * 60 * 60 * 1000).toISOString();
  const in4h = new Date(now + 4 * 60 * 60 * 1000).toISOString();

  await page.evaluate(
    async ({ token, in1h: t1, in2h: t2, in3h: t3, in4h: t4 }) => {
      const headers = {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      };
      const channels = [
        { name: "Estadio Liga", group: "LIGA", ace: "2000000000000000000000000000000000000001" },
        { name: "Cancha Basket", group: "BALONCESTO", ace: "2000000000000000000000000000000000000002" },
        { name: "Circuito Motor", group: "MOTOR", ace: "2000000000000000000000000000000000000003" },
        { name: "Pista Tenis", group: "TENIS", ace: "2000000000000000000000000000000000000004" },
        { name: "Red NFL", group: "USA", ace: "2000000000000000000000000000000000000005" },
        { name: "La 1", group: "TDT", ace: "2000000000000000000000000000000000000006" },
      ];
      let firstChannelId = "";
      for (const ch of channels) {
        const res = await fetch("/v1/channels", {
          method: "POST",
          headers,
          body: JSON.stringify({
            name: ch.name,
            group: ch.group,
            acestreamId: ch.ace,
            quality: "FHD",
          }),
        });
        const data = await res.json() as { channel?: { id: string } };
        if (!firstChannelId && data.channel?.id) firstChannelId = data.channel.id;
      }
      // Añadir segunda fuente a Estadio Liga para probar selector de fuentes en móvil portrait
      if (firstChannelId) {
        await fetch(`/v1/channels/${firstChannelId}/sources`, {
          method: "POST",
          headers,
          body: JSON.stringify({
            acestreamId: "2000000000000000000000000000000000000099",
            quality: "HD",
            label: "Respaldo",
          }),
        });
      }

      // 6 grupos deportivos hoy para forzar desbordamiento en la tira de chips de Agenda en PC
      await fetch("/v1/events/import", {
        method: "POST",
        headers,
        body: JSON.stringify({
          source: "e2e-ux",
          events: [
            {
              sport: "football",
              competition: "LaLiga EA Sports",
              title: "Atlético Norte - Deportivo Sur (Jornada Especial de Copa)",
              startsAt: t1,
              timeKnown: true,
              broadcasters: ["Estadio Liga"],
            },
            {
              sport: "football",
              competition: "Champions League",
              title: "Club Norte - Estrella Este",
              startsAt: t2,
              timeKnown: true,
              broadcasters: ["Estadio Liga"],
            },
            {
              sport: "nba",
              competition: "NBA",
              title: "Boston - Miami",
              startsAt: t2,
              timeKnown: true,
              broadcasters: ["Cancha Basket"],
            },
            {
              sport: "f1",
              competition: "Fórmula 1",
              title: "Clasificación Gran Premio",
              startsAt: t3,
              timeKnown: true,
              broadcasters: ["Circuito Motor"],
            },
            {
              sport: "tennis",
              competition: "ATP Masters 1000",
              title: "Final Individual Masculina",
              startsAt: t3,
              timeKnown: true,
              broadcasters: ["Pista Tenis"],
            },
            {
              sport: "nfl",
              competition: "NFL",
              title: "Eagles - Chiefs",
              startsAt: t4,
              timeKnown: true,
              broadcasters: ["Red NFL"],
            },
            {
              sport: "other",
              competition: "Ciclismo Clásica",
              title: "Etapa de Montaña",
              startsAt: t4,
              timeKnown: true,
              broadcasters: ["La 1"],
            },
          ],
        }),
      });
    },
    { token: TOKEN, in1h, in2h, in3h, in4h },
  );
}

test.describe("Revisión UX: Agenda pulsable y búsqueda, tira desplazable en PC, numeración estable, señal y sticky móvil", () => {
  test.afterEach(async ({ page }) => {
    await clearCatalog(page);
  });

  test("numeración estable, leyenda de barras de señal, enlace N eventos en Agenda, Agenda pulsable/búsqueda y tira desplazable en PC", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await loginAdmin(page);
    await clearCatalog(page);
    await seedUxFixture(page);
    await page.reload();
    await expect(page.locator("#app")).toBeVisible();

    // 1) Numeración estable: recordar número de "La 1" en Todos y comprobar que no cambia en TDT ni al buscar
    const la1RowAll = page.locator("#channels li", { hasText: "La 1" });
    const la1DialAll = (await la1RowAll.locator(".channel-dial").textContent())?.trim();
    expect(la1DialAll).toBeTruthy();
    expect(la1DialAll).not.toBe("01");

    await page.locator('#groups button[data-category="tdt"]').click();
    await expect(page.locator("#channels li")).toHaveCount(1);
    await expect(page.locator("#channels .channel-dial").first()).toHaveText(la1DialAll!);

    await page.locator('#groups button[data-category="all"]').click();
    await page.locator("#search-toggle").click();
    await page.locator("#search").fill("La 1");
    await expect(page.locator("#channels li")).toHaveCount(1);
    await expect(page.locator("#channels .channel-dial").first()).toHaveText(la1DialAll!);
    await page.locator("#search-clear").click();

    // 2) Leyenda accesible de barras de señal + tooltip title en .signal-bars
    const signalBarTitle = await page.locator("#channels .signal-bars").first().getAttribute("title");
    expect(signalBarTitle ?? "").toMatch(/comprobaci/i);
    await expect(page.locator("#signal-legend")).toBeVisible();
    await page.locator("#signal-legend > summary").click();
    await expect(page.locator("#signal-legend .signal-legend-body")).toBeVisible();
    await page.locator("#signal-legend > summary").click();

    // 3) Enlace discreto "2 eventos en Agenda" en Estadio Liga lleva a Agenda filtrada por ese canal
    const ligaRow = page.locator("#channels li", { hasText: "Estadio Liga" });
    const agendaLink = ligaRow.locator(".channel-agenda-link");
    await expect(agendaLink).toHaveText("2 eventos en Agenda");
    await agendaLink.click();

    await expect(page.locator("#panel-agenda")).toBeVisible();
    await expect(page.locator("#agenda-search")).toHaveValue("Estadio Liga");
    await expect(page.locator(".agenda-item")).toHaveCount(2);

    // 4) Búsqueda en Agenda por equipo, competición y canal
    await page.locator("#agenda-search-clear").click();
    await expect(page.locator("#agenda-search")).toHaveValue("");
    await expect(page.locator(".agenda-item")).toHaveCount(7);

    await page.locator("#agenda-search").fill("Boston");
    await expect(page.locator(".agenda-item")).toHaveCount(1);
    await expect(page.locator(".agenda-item")).toContainText("Boston - Miami");

    await page.locator("#agenda-search").fill("ATP Masters");
    await expect(page.locator(".agenda-item")).toHaveCount(1);
    await expect(page.locator(".agenda-item")).toContainText("Final Individual Masculina");

    await page.locator("#agenda-search").fill("Circuito Motor");
    await expect(page.locator(".agenda-item")).toHaveCount(1);
    await expect(page.locator(".agenda-item")).toContainText("Clasificación Gran Premio");
    await page.locator("#agenda-search-clear").click();

    // 5) Evento pulsable: pulsar el cuerpo del evento (.agenda-item-trigger) abre y reproduce el canal emisor
    const eventTrigger = page.locator(".agenda-item", { hasText: "Atlético Norte - Deportivo Sur" }).locator(".agenda-item-trigger");
    await expect(eventTrigger).toBeVisible();
    await eventTrigger.click();
    await expect(page.locator("#app")).toHaveAttribute("data-player-layout", "active");
    await expect(page.locator("#stage-title")).toHaveText("Estadio Liga");
    await page.waitForFunction(
      () => {
        const video = document.querySelector("video");
        return Boolean(video && video.readyState >= 2 && !video.paused && video.currentTime > 0);
      },
      { timeout: 60_000 },
    );

    // 6) PC con reproductor activo (columna derecha estrecha): la tira de chips de deportes de Agenda
    // desborda y se puede desplazar con los botones de flecha y la rueda del ratón
    const sportWrap = page.locator("#agenda-sport-chips").locator("..");
    const nextBtn = sportWrap.locator(".h-scroll-next");
    const prevBtn = sportWrap.locator(".h-scroll-prev");
    await expect(nextBtn).toBeVisible();
    await expect(prevBtn).toBeDisabled();
    await expect(nextBtn).toBeEnabled();

    const initialScroll = await page.locator("#agenda-sport-chips").evaluate((el) => el.scrollLeft);
    await nextBtn.click();
    await page.waitForFunction(
      (before) => (document.querySelector("#agenda-sport-chips")?.scrollLeft ?? 0) > before,
      initialScroll,
    );
    const afterArrowScroll = await page.locator("#agenda-sport-chips").evaluate((el) => el.scrollLeft);
    expect(afterArrowScroll).toBeGreaterThan(initialScroll);

    // Rueda vertical sobre la tira se convierte en desplazamiento horizontal
    const box = await page.locator("#agenda-sport-chips").boundingBox();
    expect(box).toBeTruthy();
    await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
    await page.mouse.wheel(0, 160);
    await page.waitForFunction(
      (before) => (document.querySelector("#agenda-sport-chips")?.scrollLeft ?? 0) > before,
      afterArrowScroll,
    );

    // 7) Móvil portrait (390x844): el reproductor sticky NO tapa el selector de fuente (#sources-wrap)
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(150);
    await page.evaluate(() => window.scrollTo(0, 260));
    await page.waitForTimeout(100);
    const mobileOverlap = await page.evaluate(() => {
      const stageRect = document.querySelector<HTMLElement>("#stage")!.getBoundingClientRect();
      const sourcesRect = document.querySelector<HTMLElement>("#sources-toggle")!.getBoundingClientRect();
      return {
        stageBottom: stageRect.bottom,
        sourcesTop: sourcesRect.top,
        sourcesHeight: sourcesRect.height,
        overflowX: document.documentElement.scrollWidth > window.innerWidth,
      };
    });
    expect(mobileOverlap.sourcesHeight).toBeGreaterThanOrEqual(40);
    expect(mobileOverlap.sourcesTop).toBeGreaterThanOrEqual(mobileOverlap.stageBottom - 2);
    expect(mobileOverlap.overflowX).toBe(false);

    // Barrido Axe en oscuro y claro (Agenda y Canales)
    const darkAxe = await new AxeBuilder({ page }).include("main").analyze();
    expect(darkAxe.violations).toEqual([]);

    await page.locator("#settings-open").click();
    await page.locator("#session-drawer > summary").click();
    await page.locator('#theme-swatches button[data-palette-id="dia-de-grada"]').click();
    await page.locator("#settings-close").click();

    await page.locator("#tab-channels").click();
    const lightAxe = await new AxeBuilder({ page }).include("main").analyze();
    expect(lightAxe.violations).toEqual([]);
  });

  test("failover automático con fuente muerta seguida de fuente buena muestra Fuente 2 de 2 y reproduce vídeo", async ({
    page,
  }) => {
    const DEAD_ACE = "3000000000000000000000000000000000000001";
    const GOOD_ACE = "3000000000000000000000000000000000000002";

    await page.setViewportSize({ width: 1280, height: 800 });
    await loginAdmin(page);
    await clearCatalog(page);

    await page.evaluate(
      async ({ token, deadAce, goodAce }) => {
        const headers = {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        };
        const created = await fetch("/v1/channels", {
          method: "POST",
          headers,
          body: JSON.stringify({
            name: "Canal Failover E2E",
            group: "LIGA",
            acestreamId: deadAce,
            quality: "FHD",
          }),
        });
        const data = await created.json() as { channel: { id: string } };
        await fetch(`/v1/channels/${data.channel.id}/sources`, {
          method: "POST",
          headers,
          body: JSON.stringify({
            acestreamId: goodAce,
            quality: "HD",
            label: "Respaldo sano",
          }),
        });
      },
      { token: TOKEN, deadAce: DEAD_ACE, goodAce: GOOD_ACE },
    );

    const openAttempts: string[] = [];
    let releaseGoodSource!: () => void;
    const goodSourceGate = new Promise<void>((resolve) => {
      releaseGoodSource = resolve;
    });
    let goodSourceReached!: () => void;
    const goodSourceStarted = new Promise<void>((resolve) => {
      goodSourceReached = resolve;
    });

    await page.route("**/v1/sessions", async (route) => {
      if (route.request().method() !== "POST") {
        await route.continue();
        return;
      }
      const body = route.request().postDataJSON() as { aceId?: string } | null;
      const aceId = body?.aceId ?? "";
      openAttempts.push(aceId);
      if (aceId === DEAD_ACE) {
        await route.fulfill({
          status: 503,
          contentType: "application/json; charset=utf-8",
          body: JSON.stringify({ error: "El motor ha rechazado el canal." }),
        });
        return;
      }
      goodSourceReached();
      await goodSourceGate;
      await route.continue();
    });

    await page.reload();
    await expect(page.locator("#app")).toBeVisible();

    const channelBtn = page.locator("#channels .channel-play", { hasText: "Canal Failover E2E" });
    await expect(channelBtn).toBeVisible();
    await channelBtn.click();

    await goodSourceStarted;
    await expect(page.locator("#app")).toHaveAttribute("data-player-layout", "active");
    await expect(page.locator("#overlay-kicker")).toContainText("Fuente 2 de 2");
    await expect(page.locator("#overlay-detail")).toContainText("Fuente 2 de 2");

    releaseGoodSource();

    await page.waitForFunction(
      () => {
        const video = document.querySelector("video");
        return Boolean(video && video.readyState >= 2 && !video.paused && video.currentTime > 0);
      },
      { timeout: 60_000 },
    );

    await expect(page.locator("#stage-kicker")).toHaveText("En directo");
    await page.locator("#sources-toggle").click();
    await expect(page.locator('.source-chip[aria-pressed="true"]')).toContainText("Respaldo sano");
    expect(openAttempts.slice(0, 2)).toEqual([DEAD_ACE, GOOD_ACE]);
  });
});
