import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  agendaDeskTabVisible,
  applyAdminChrome,
  applyAgendaAddWrap,
  canManageCatalog,
  parseSessionRole,
  shouldShowOverlaySettings,
} from "../src/session-role.ts";

describe("session-role", () => {
  it("parseSessionRole acepta admin y lector", () => {
    assert.equal(parseSessionRole({ role: "admin", deviceId: "x" }), "admin");
    assert.equal(parseSessionRole({ role: "lector", deviceId: "y" }), "lector");
    assert.equal(parseSessionRole({ role: "guest" }), null);
    assert.equal(parseSessionRole(null), null);
    assert.equal(parseSessionRole("admin"), null);
  });

  it("canManageCatalog solo con admin", () => {
    assert.equal(canManageCatalog("admin"), true);
    assert.equal(canManageCatalog("lector"), false);
    assert.equal(canManageCatalog(null), false);
    assert.equal(canManageCatalog(undefined), false);
  });

  it("shouldShowOverlaySettings solo sin canales y con admin", () => {
    assert.equal(shouldShowOverlaySettings("admin", false), true);
    assert.equal(shouldShowOverlaySettings("admin", true), false);
    assert.equal(shouldShowOverlaySettings("lector", false), false);
    assert.equal(shouldShowOverlaySettings(null, false), false);
  });

  it("applyAdminChrome oculta formularios para lector y ante rol desconocido", () => {
    const targets = {
      addForm: { hidden: false },
      importSection: { hidden: false },
      manageSection: { hidden: false },
      pairOpen: { hidden: false },
      agendaCreateDetails: { hidden: false },
      agendaImportDetails: { hidden: false },
    } as {
      addForm: HTMLElement;
      importSection: HTMLElement;
      manageSection: HTMLElement;
      pairOpen: HTMLButtonElement;
      agendaCreateDetails: HTMLElement;
      agendaImportDetails: HTMLElement;
    };

    applyAdminChrome("admin", targets);
    assert.equal(targets.addForm.hidden, false);
    assert.equal(targets.pairOpen.hidden, false);
    assert.equal(targets.agendaCreateDetails.hidden, false);
    assert.equal(targets.agendaImportDetails.hidden, false);

    applyAdminChrome("lector", targets);
    assert.equal(targets.addForm.hidden, true);
    assert.equal(targets.importSection.hidden, true);
    assert.equal(targets.manageSection.hidden, true);
    assert.equal(targets.pairOpen.hidden, true);
    assert.equal(targets.agendaCreateDetails.hidden, true);
    assert.equal(targets.agendaImportDetails.hidden, true);

    applyAdminChrome(null, targets);
    assert.equal(targets.addForm.hidden, true);
    assert.equal(targets.agendaCreateDetails.hidden, true);
  });

  it("applyAgendaAddWrap oculta y bloquea el acceso para lector y lo abre para admin sin pestaña", () => {
    const wrap = { hidden: true } as HTMLElement;
    const addButton = { disabled: false } as HTMLButtonElement;

    assert.equal(agendaDeskTabVisible({ hasEvents: false, agendaForced: false, activeDeskTab: "channels" }), false);

    applyAgendaAddWrap("lector", wrap, addButton, false);
    assert.equal(wrap.hidden, true);
    assert.equal(addButton.disabled, true);

    applyAgendaAddWrap("admin", wrap, addButton, false);
    assert.equal(wrap.hidden, false);
    assert.equal(addButton.disabled, false);

    applyAgendaAddWrap("admin", wrap, addButton, true);
    assert.equal(wrap.hidden, true);
    assert.equal(addButton.disabled, true);

    applyAgendaAddWrap(null, wrap, addButton, false);
    assert.equal(wrap.hidden, true);
    assert.equal(addButton.disabled, true);
  });
});
