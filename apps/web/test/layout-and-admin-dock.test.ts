import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { Window as HappyWindow } from "happy-dom";
import { createAdminDock } from "../src/admin-dock.ts";
import { ensureAppShellMounted } from "../src/app-shell.ts";
import { resolvePlayerLayoutMode } from "../src/layout-state.ts";
import { applyAdminChrome, deskTabsBarVisible } from "../src/session-role.ts";

describe("layout-state y admin-dock", () => {
  it("resolvePlayerLayoutMode mantiene active para cualquier selección (connecting..error) y fullscreen", () => {
    assert.equal(resolvePlayerLayoutMode({ hasSelection: false, phase: "idle", isFullscreen: false }), "idle");
    assert.equal(resolvePlayerLayoutMode({ hasSelection: false, phase: "idle", isFullscreen: true }), "active");
    for (const phase of ["connecting", "ready", "playing", "paused", "buffering", "ended", "error"] as const) {
      assert.equal(
        resolvePlayerLayoutMode({ hasSelection: true, phase, isFullscreen: false }),
        "active",
        `phase=${phase} con selección debe ser active`,
      );
    }
  });

  it("createAdminDock reubica una única instancia DOM sin duplicar IDs y conserva <details open> y valores de formulario", () => {
    const win = new HappyWindow({ url: "https://bootleague.test/" });
    const doc = win.document;
    doc.body.innerHTML = `
      <div id="panel-admin">
        <div id="admin-panel-slot">
          <div id="admin-tools">
            <div id="accounts-panel-slot"></div>
            <div id="devices-panel-slot"></div>
            <details id="add-drawer"><summary>Añadir</summary><form id="add"><input name="name" value="" /></form></details>
            <details id="import-drawer"><summary>Importar</summary></details>
          </div>
        </div>
      </div>
      <dialog id="settings-dialog">
        <div class="settings-body">
          <div id="settings-admin-slot"></div>
        </div>
      </dialog>
    `;

    const adminTools = doc.querySelector<HTMLElement>("#admin-tools")!;
    const panelSlot = doc.querySelector<HTMLElement>("#admin-panel-slot")!;
    const settingsSlot = doc.querySelector<HTMLElement>("#settings-admin-slot")!;
    const addDrawer = doc.querySelector<HTMLDetailsElement>("#add-drawer")!;
    const nameInput = doc.querySelector<HTMLInputElement>('#add input[name="name"]')!;

    const dock = createAdminDock({ adminTools, panelSlot, settingsSlot });
    assert.equal(dock.location(), "panel");

    addDrawer.open = true;
    nameInput.value = "Canal Persistente";

    // Mover a Ajustes
    dock.mountInSettings();
    assert.equal(dock.location(), "settings");
    assert.equal(doc.querySelectorAll("#admin-tools").length, 1);
    assert.equal(doc.querySelectorAll("#add-drawer").length, 1);
    assert.equal(doc.querySelector("#settings-admin-slot #admin-tools"), adminTools);
    assert.equal(addDrawer.open, true);
    assert.equal(nameInput.value, "Canal Persistente");

    // Devolver a pestaña Admin al cerrar Ajustes
    dock.mountInPanel();
    assert.equal(dock.location(), "panel");
    assert.equal(doc.querySelectorAll("#admin-tools").length, 1);
    assert.equal(doc.querySelector("#admin-panel-slot #admin-tools"), adminTools);
    assert.equal(addDrawer.open, true);
    assert.equal(nameInput.value, "Canal Persistente");

    // Degradación admin -> lector cierra drawers y oculta el árbol
    dock.closeAllDrawers();
    assert.equal(addDrawer.open, false);

    const adminTab = doc.createElement("button");
    const adminPanel = doc.querySelector<HTMLElement>("#panel-admin")!;
    const dummy = doc.createElement("div");
    applyAdminChrome("lector", {
      adminTools,
      adminTab,
      adminPanel,
      addForm: addDrawer,
      importSection: doc.querySelector<HTMLElement>("#import-drawer")!,
      manageSection: dummy,
      agendaCreateDetails: dummy,
      agendaImportDetails: dummy,
    });
    assert.equal(adminTools.hidden, true);
    assert.equal(adminTab.hidden, true);
    assert.equal(adminPanel.hidden, true);
    assert.equal(deskTabsBarVisible({ agendaVisible: false, role: "lector" }), false);
    assert.equal(deskTabsBarVisible({ agendaVisible: false, role: "admin" }), false);
    assert.equal(deskTabsBarVisible({ agendaVisible: true, role: "lector" }), true);

    win.close();
  });

  it("shell montado mantiene #continue-watching fuera de #stage y #sources-wrap para seguir accesible en idle", () => {
    const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
    const win = new HappyWindow({ url: "https://bootleague.test/" });
    const doc = win.document;
    doc.documentElement.innerHTML = html;
    ensureAppShellMounted(doc as unknown as Document);

    const stage = doc.querySelector("#stage");
    const sourcesWrap = doc.querySelector("#sources-wrap");
    const desk = doc.querySelector(".desk");
    const continueBtn = doc.querySelector("#continue-watching");
    const mast = doc.querySelector(".mast");
    const mastActions = doc.querySelector(".mast-actions");
    const deskTabs = doc.querySelector("#desk-tabs");
    const tabAdmin = doc.querySelector("#tab-admin");
    const searchToggle = doc.querySelector("#search-toggle");
    const searchBox = doc.querySelector<HTMLElement>("#search-box");

    assert.ok(stage && sourcesWrap && desk && continueBtn && mast && mastActions && deskTabs && tabAdmin && searchToggle && searchBox);
    assert.equal(stage.contains(continueBtn), false);
    assert.equal(sourcesWrap.contains(continueBtn), false);
    assert.equal(desk.contains(continueBtn), true);
    assert.equal(mast.contains(deskTabs), true);
    assert.equal(mastActions.contains(tabAdmin), true);
    assert.equal(deskTabs.contains(tabAdmin), false);
    assert.equal(searchBox.hidden, true);

    win.close();
  });
});
