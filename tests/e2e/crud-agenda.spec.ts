import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

const TOKEN = process.env.BOOTLEAGUE_TOKEN ?? "";
if (!TOKEN) throw new Error("Falta BOOTLEAGUE_TOKEN");

const ACE_ONE = "2222222222222222222222222222222222222222";
const ACE_TWO = "3333333333333333333333333333333333333333";

async function login(page: Page) {
  await page.goto("/");
  await page.evaluate(() => {
    sessionStorage.clear();
    localStorage.clear();
  });
  await page.goto("/");
  await expect(page.locator("#gate-manual-details")).toBeVisible();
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

test.describe("CRUD de canales/fuentes y Agenda", () => {
  test.afterEach(async ({ page }) => {
    await clearCatalog(page);
  });

  test("edita canal, gestiona fuentes y muestra 409 al intentar borrar la última fuente", async ({ page }) => {
    await login(page);
    await clearCatalog(page);
    await page.reload();
    await login(page);

    await page.locator("#settings-open").click();
    await page.locator("#add-drawer > summary").click();
    const add = page.locator("#add");
    await add.locator('input[name="name"]').fill("Red Motor");
    await add.locator('input[name="group"]').fill("Fórmula 1");
    await add.locator('input[name="ace"]').fill(ACE_ONE);
    await add.locator('select[name="quality"]').selectOption("HD");
    await add.getByRole("button", { name: "Añadir canal" }).click();
    await expect(page.locator("#add-error")).toContainText("Canal añadido");

    // Las filas visibles de canal no muestran botones CRUD.
    await expect(page.locator("#channels .channel-edit")).toHaveCount(0);
    await expect(page.locator("#channels .channel-remove")).toHaveCount(0);

    await page.locator("#manage-channels-drawer > summary").click();
    await page.locator("#manage-channels-list").getByRole("button", { name: "Editar Red Motor" }).click();
    await expect(page.locator("#channel-dialog")).toBeVisible();

    // Intento de borrar la única fuente -> 409 visible en UI.
    await page.getByRole("button", { name: "Borrar fuente 1" }).click();
    await expect(page.locator("#edit-sources-status")).toContainText("última fuente");

    // Editar datos del canal (nombre, emisora y deporte).
    const editForm = page.locator("#edit-channel-form");
    await editForm.locator('input[name="name"]').fill("Circuito F1");
    await editForm.locator('input[name="broadcaster"]').fill("Red Motor");
    await editForm.locator('input[name="sports"][value="f1"]').check();
    await editForm.getByRole("button", { name: "Guardar canal" }).click();
    await expect(page.locator("#edit-channel-status")).toContainText("Canal actualizado");

    // Añadir segunda fuente, reordenar y borrar la antigua.
    const addSource = page.locator("#add-source-form");
    await addSource.locator('input[name="ace"]').fill(ACE_TWO);
    await addSource.locator('input[name="label"]').fill("Principal 4K");
    await addSource.locator('select[name="quality"]').selectOption("4K");
    await addSource.getByRole("button", { name: "Añadir fuente" }).click();
    await expect(page.locator("#add-source-status")).toContainText("Fuente añadida");
    await expect(page.locator(".edit-source-row")).toHaveCount(2);

    // Subir la segunda fuente a primera posición.
    await page.locator(".edit-source-row").nth(1).getByRole("button", { name: "Subir" }).click();
    await expect(page.locator("#edit-sources-status")).toContainText("Orden de fuentes guardado");

    // Editar etiqueta de la primera fuente.
    await page.getByLabel("Etiqueta fuente 1").fill("Principal UHD");
    await page.locator(".edit-source-row").nth(0).getByRole("button", { name: "Guardar" }).click();
    await expect(page.locator("#edit-sources-status")).toContainText("Fuente 1 actualizada");

    // Borrar la segunda fuente ahora que hay dos.
    await page.getByRole("button", { name: "Borrar fuente 2" }).click();
    await expect(page.locator("#edit-sources-status")).toContainText("Fuente eliminada");
    await expect(page.locator(".edit-source-row")).toHaveCount(1);

    // Accesibilidad axe sobre el diálogo de edición en claro y oscuro.
    const editLightA11y = await new AxeBuilder({ page }).include("#channel-dialog").analyze();
    expect(editLightA11y.violations).toEqual([]);

    await page.locator("#channel-dialog-close").click();
    await expect(page.locator("#channel-dialog")).toBeHidden();
    await page.locator("#settings-close").click();
    await expect(page.locator("#settings-dialog")).toBeHidden();
    await expect(page.locator(".channel-play", { hasText: "Circuito F1" })).toBeVisible();

    // Favoritos locales en dispositivo con botón estrella accesible (nunca en catalog.json).
    await page.getByRole("button", { name: "Añadir Circuito F1 a favoritos" }).click();
    await expect(page.getByRole("button", { name: "Quitar Circuito F1 de favoritos" })).toHaveAttribute("aria-pressed", "true");
    const storedFavs = await page.evaluate(() => localStorage.getItem("bootleague.channel-favorites.v1"));
    expect(storedFavs).toBeTruthy();
  });

  test("crea evento en Agenda, reproduce desde el canal coincidente y pasa axe en claro, oscuro y móvil 390 px", async ({ page }) => {
    await login(page);
    await clearCatalog(page);
    await page.reload();
    await login(page);

    // Crea un canal con emisora Red Motor y deporte F1 para el matching.
    await page.locator("#settings-open").click();
    await page.locator("#add-drawer > summary").click();
    const add = page.locator("#add");
    await add.locator('input[name="name"]').fill("Circuito F1 Directo");
    await add.locator('input[name="group"]').fill("Fórmula 1");
    await add.locator('input[name="ace"]').fill(ACE_ONE);
    await add.locator('select[name="quality"]').selectOption("FHD");
    await add.getByRole("button", { name: "Añadir canal" }).click();
    await expect(page.locator("#add-error")).toContainText("Canal añadido");

    await page.locator("#manage-channels-drawer > summary").click();
    await page.locator("#manage-channels-list").getByRole("button", { name: "Editar Circuito F1 Directo" }).click();
    await page.locator('#edit-channel-form input[name="broadcaster"]').fill("Red Motor");
    await page.locator('#edit-channel-form input[name="sports"][value="f1"]').check();
    await page.locator("#edit-channel-form").getByRole("button", { name: "Guardar canal" }).click();
    await expect(page.locator("#edit-channel-status")).toContainText("Canal actualizado");
    await page.locator("#channel-dialog-close").click();
    await page.locator("#settings-close").click();

    // Cambiar a pestaña Agenda y crear evento.
    // Sin eventos la pestaña Agenda no se muestra: se llega desde "Añadir evento".
    await expect(page.locator("#tab-agenda")).toBeHidden();
    await page.getByRole("button", { name: "Añadir evento" }).click();
    await expect(page.locator("#panel-agenda")).toBeVisible();
    await expect(page.locator("#agenda-create-details")).toHaveJSProperty("open", true);
    const createForm = page.locator("#agenda-create-form");
    await createForm.locator('select[name="sport"]').selectOption("f1");
    await createForm.locator('input[name="competition"]').fill("Fórmula 1");
    await createForm.locator('input[name="title"]').fill("Gran Premio de prueba");
    const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    await createForm.locator('input[name="date"]').fill(tomorrow);
    await createForm.locator('input[name="time"]').fill("20:00");
    await createForm.locator('input[name="broadcasters"]').fill("Red Motor");
    await createForm.getByRole("button", { name: "Guardar evento" }).click();
    await expect(page.locator("#agenda-create-status")).toContainText("Evento guardado");

    const eventItem = page.locator(".agenda-item", { hasText: "Gran Premio de prueba" });
    await expect(eventItem).toBeVisible();
    await expect(eventItem).toContainText("20:00");

    // Lanzar reproducción en 1 clic desde el canal coincidente.
    await eventItem.getByRole("button", { name: "Ver en Circuito F1 Directo" }).click();
    await page.waitForFunction(
      () => {
        const video = document.querySelector("video");
        if (!video) return false;
        return video.readyState >= 2 && !video.paused && video.currentTime > 0;
      },
      { timeout: 60_000 },
    );
    await expect(page.locator("#stage-kicker")).toHaveText("En directo");
    await page.locator("#stop").click();
    await expect(page.locator("#stop")).toBeDisabled();

    // Importar JSON en Agenda (sin hora + evento ya terminado) y comprobar filtrado y toggle Ver terminados.
    await page.locator("#agenda-import-details summary").click();
    const importForm = page.locator("#agenda-import-form");
    await importForm.locator('input[name="source"]').fill("feed-e2e");
    const pastIso = new Date(Date.now() - 4 * 60 * 60 * 1000).toISOString();
    await importForm.locator('textarea[name="eventsJson"]').fill(JSON.stringify([
      {
        sport: "nfl",
        competition: "NFL",
        title: "Partido importado",
        startsAt: tomorrow,
        timeKnown: false,
        broadcasters: ["Red Motor"],
      },
      {
        sport: "nfl",
        competition: "NFL",
        title: "Partido terminado",
        startsAt: pastIso,
        timeKnown: true,
        broadcasters: ["Red Motor"],
      },
    ]));
    await importForm.getByRole("button", { name: "Importar eventos" }).click();
    await expect(page.locator("#agenda-import-status")).toContainText("2 eventos importados");
    // En Mañana aparecen los 2 eventos de mañana y el evento terminado de hoy queda oculto automáticamente.
    await page.locator('#agenda-day-chips button[data-day="tomorrow"]').click();
    await expect(page.locator(".agenda-item")).toHaveCount(2);
    await expect(page.locator(".agenda-item", { hasText: "Partido terminado" })).toHaveCount(0);

    // En Hoy el evento terminado también queda oculto (sin checkbox Ver terminados).
    await page.locator('#agenda-day-chips button[data-day="today"]').click();
    await expect(page.locator(".agenda-item", { hasText: "Partido terminado" })).toHaveCount(0);
    await page.locator('#agenda-day-chips button[data-day="tomorrow"]').click();

    // Auto-filtrado instantáneo por píldora NFL (sin botón Filtrar ni Limpiar).
    await page.locator('#agenda-sport-chips button[data-sport-group="nfl"]').click();
    await expect(page.locator(".agenda-item")).toHaveCount(1);
    await expect(page.locator(".agenda-item")).toContainText("Partido importado");

    // Volver a Todos los deportes de Mañana
    await page.locator('#agenda-sport-chips button[data-sport-group=""]').click();
    await expect(page.locator(".agenda-item")).toHaveCount(2);

    // Chequeos de accesibilidad axe en la vista de Agenda: oscuro (por defecto), claro y móvil 390 px.
    const agendaDarkA11y = await new AxeBuilder({ page }).include("main").analyze();
    expect(agendaDarkA11y.violations).toEqual([]);

    await page.locator("#settings-open").click();
    await page.locator("#session-drawer > summary").click();
    await page.locator('#theme-swatches button[data-palette-id="dia-de-grada"]').click();
    await page.locator("#settings-close").click();
    const agendaLightA11y = await new AxeBuilder({ page }).include("main").analyze();
    expect(agendaLightA11y.violations).toEqual([]);

    await page.setViewportSize({ width: 390, height: 844 });
    const agendaMobileA11y = await new AxeBuilder({ page }).include("main").analyze();
    expect(agendaMobileA11y.violations).toEqual([]);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    expect(overflow).toBe(false);

    // Borrar un evento desde la UI (confirmación en 2 clics para evitar borrados accidentales).
    await page.getByRole("button", { name: "Borrar Partido importado" }).click();
    await expect(page.locator(".agenda-item")).toHaveCount(2);
    await page.getByRole("button", { name: "Confirmar borrado de Partido importado" }).click();
    await expect(page.locator(".agenda-item")).toHaveCount(1);
  });
});
