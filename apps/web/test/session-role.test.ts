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

  it("applyAdminChrome oculta y cierra todos los contenedores admin para lector, rol null y degradación admin -> lector", () => {
    const makeDrawer = (open = true) => ({ hidden: false, open }) as unknown as HTMLDetailsElement;
    const targets = {
      addForm: makeDrawer(true),
      importSection: makeDrawer(true),
      m3uSourcesSection: makeDrawer(true),
      manageSection: makeDrawer(true),
      catalogCheckSection: makeDrawer(true),
      diagnosticsSection: makeDrawer(true),
      agendaCreateDetails: makeDrawer(true),
      agendaImportDetails: makeDrawer(true),
    };

    applyAdminChrome("admin", targets);
    for (const el of Object.values(targets)) {
      assert.equal(el.hidden, false);
      assert.equal(el.open, true, "admin conserva el estado abierto elegido por el usuario");
    }

    applyAdminChrome("lector", targets);
    for (const el of Object.values(targets)) {
      assert.equal(el.hidden, true);
      assert.equal(el.open, false, "al pasar a lector cierra y oculta el contenedor completo");
    }

    applyAdminChrome(null, targets);
    for (const el of Object.values(targets)) {
      assert.equal(el.hidden, true);
      assert.equal(el.open, false);
    }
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

    // admin -> lector con fallo temporal de /v1/me
    role = "admin";
    targets = makeTargets();
    const res2 = await enterWithFailClosedRole({
      setRole: (r) => { role = r; },
      applyChrome: (r) => applyAdminChrome(r, targets),
      loadCatalog: async () => undefined,
      loadMe: async () => { throw new Error("network error"); },
      retryDelaysMs: [1],
      sleep: async () => undefined,
    });
    assert.equal(res2.status, "ok");
    if (res2.status === "ok") {
      assert.equal(res2.role, null);
      assert.equal(res2.meFailed, true);
    }
    assert.equal(role, null);
    assert.equal(targets.addForm.hidden, true);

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
  });
});
