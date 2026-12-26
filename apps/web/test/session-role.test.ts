import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  agendaDeskTabVisible,
  applyAdminChrome,
  applyAgendaAddWrap,
  canManageCatalog,
  enterWithFailClosedRole,
  parseSessionRole,
  shouldShowOverlaySettings,
  type SessionRole,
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

  it("P1.3: enterWithFailClosedRole limpia permisos visuales antes de cargar catálogo y ante 503 o fallo de /v1/me", async () => {
    const makeTargets = () => ({
      addForm: { hidden: false } as HTMLElement,
      importSection: { hidden: false } as HTMLElement,
      manageSection: { hidden: false } as HTMLElement,
      pairOpen: { hidden: false } as HTMLButtonElement,
      agendaCreateDetails: { hidden: false } as HTMLElement,
      agendaImportDetails: { hidden: false } as HTMLElement,
    });

    // admin -> lector con catálogo 503
    let role: SessionRole | null = "admin";
    let targets = makeTargets();
    const res1 = await enterWithFailClosedRole({
      setRole: (r) => { role = r; },
      applyChrome: (r) => applyAdminChrome(r, targets),
      loadCatalog: async () => { throw new Error("503 Service Unavailable"); },
      loadMe: async () => ({ role: "lector" }),
    });
    assert.equal(res1.status, "catalog-error");
    assert.equal(role, null);
    assert.equal(targets.addForm.hidden, true);
    assert.equal(targets.pairOpen.hidden, true);

    // admin -> lector con fallo temporal de /v1/me
    role = "admin";
    targets = makeTargets();
    const res2 = await enterWithFailClosedRole({
      setRole: (r) => { role = r; },
      applyChrome: (r) => applyAdminChrome(r, targets),
      loadCatalog: async () => undefined,
      loadMe: async () => { throw new Error("network error"); },
    });
    assert.equal(res2.status, "ok");
    if (res2.status === "ok") {
      assert.equal(res2.role, null);
      assert.equal(res2.meFailed, true);
    }
    assert.equal(role, null);
    assert.equal(targets.addForm.hidden, true);
    assert.equal(targets.pairOpen.hidden, true);

    // lector -> admin con catálogo 503 (reintento fallido tampoco restaura ni habilita admin)
    role = "lector";
    targets = makeTargets();
    const res3 = await enterWithFailClosedRole({
      setRole: (r) => { role = r; },
      applyChrome: (r) => applyAdminChrome(r, targets),
      loadCatalog: async () => { throw new Error("503 Service Unavailable"); },
      loadMe: async () => ({ role: "admin" }),
    });
    assert.equal(res3.status, "catalog-error");
    assert.equal(role, null);
    assert.equal(targets.addForm.hidden, true);
    assert.equal(targets.pairOpen.hidden, true);
  });
});
