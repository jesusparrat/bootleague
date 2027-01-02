import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it } from "node:test";

import { APP_SHELL_FULL_HTML } from "../src/app-shell.ts";

describe("invariantes UX 8B-2", () => {
  const webRoot = resolve(import.meta.dirname, "..");
  const indexHtml = readFileSync(resolve(webRoot, "index.html"), "utf8");
  const fullHtml = `${indexHtml}\n${APP_SHELL_FULL_HTML}`;
  const stylesCss = readFileSync(resolve(webRoot, "src/styles.css"), "utf8");
  const mainTs = readFileSync(resolve(webRoot, "src/main.ts"), "utf8");
  const authAppTs = readFileSync(resolve(webRoot, "src/authenticated-app.ts"), "utf8");
  const combinedAppTs = `${mainTs}\n${authAppTs}`;

  it("portada anónima neutra: index.html sin sesión no menciona Fútbol, Canales, Agenda ni Admin", () => {
    assert.match(indexHtml, /BootLeague/);
    assert.match(indexHtml, /name="robots" content="noindex, nofollow"/);
    assert.doesNotMatch(indexHtml, /\b(?:f[uú]tbol|canales|agenda|admin|m3u)\b/i);
  });

  it("activa viewport-fit=cover, reserva #devices-panel-slot y mantiene un único botón #fullscreen", () => {
    assert.match(indexHtml, /viewport-fit=cover/);
    assert.match(fullHtml, /id="devices-panel-slot"/);
    const fullscreenMatches = fullHtml.match(/id="fullscreen"/g) ?? [];
    assert.equal(fullscreenMatches.length, 1);
  });

  it("elimina la carga de Doto sin uso en main.ts", () => {
    assert.doesNotMatch(combinedAppTs, /@fontsource-variable\/doto/);
  });

  it("aplica sticky en .stage solo en móvil portrait <= 640px con dvh y nunca en ventanas medias de PC", () => {
    assert.match(stylesCss, /@media \(max-width: 640px\) and \(orientation: portrait\)\s*\{[\s\S]*?\.stage\s*\{[\s\S]*?position:\s*sticky;[\s\S]*?dvh/);
    assert.doesNotMatch(stylesCss, /@media \(max-width: 960px\) and \(orientation: portrait\)/);
    assert.match(stylesCss, /@media \(max-width: 640px\) and \(orientation: landscape\)\s*\{[\s\S]*?position:\s*static;/);
    assert.match(stylesCss, /env\(safe-area-inset-top/);
    assert.match(stylesCss, /env\(safe-area-inset-bottom/);
    assert.match(stylesCss, /html\.modal-open/);
  });

  it("invariantes Ola 9.1: fullscreen-exit oculto con controles, iOS PWA, móvil 16px y sticky 61px", () => {
    const manifest = readFileSync(resolve(webRoot, "public/manifest.webmanifest"), "utf8");
    assert.match(stylesCss, /\.frame\[data-controls-visible="false"\]\s+\.fullscreen-exit\s*\{[\s\S]*?opacity:\s*0;[\s\S]*?pointer-events:\s*none;/);
    assert.match(stylesCss, /\.frame\[data-controls-visible="false"\]\s+\.fullscreen-exit:focus-visible/);
    assert.match(stylesCss, /:-webkit-full-screen/);
    assert.match(stylesCss, /@media \(max-width: 960px\)\s*\{[\s\S]*?font-size:\s*16px;/);
    assert.match(stylesCss, /top:\s*var\(--mast-height,\s*calc\(114px \+ env\(safe-area-inset-top, 0px\)\)\);/);
    assert.match(mainTs, /setProperty\("--mast-height"/);
    assert.match(stylesCss, /\.admin-panel-slot \.admin-tools\s*\{[\s\S]*?grid-template-columns:\s*repeat\(2, minmax\(0, 1fr\)\);/);
    assert.match(stylesCss, /overflow-y:\s*visible;/);
    assert.match(stylesCss, /overscroll-behavior:\s*contain;/);
    assert.match(indexHtml, /name="apple-mobile-web-app-status-bar-style"/);
    assert.match(indexHtml, /name="apple-mobile-web-app-title"/);
    assert.match(manifest, /"background_color":\s*"#061310"/);
    assert.match(manifest, /"theme_color":\s*"#061310"/);
  });

  it("criterio visual: radios coherentes (2px / 4-6px sin píldoras 999px), scrim HUD, listas sólidas y video inline estable", () => {
    assert.match(stylesCss, /--radius:\s*2px;/);
    assert.match(stylesCss, /--radius-control:\s*5px;/);
    assert.doesNotMatch(stylesCss, /border-radius:\s*999px;/);
    assert.match(stylesCss, /\.frame video\s*\{[\s\S]*?object-fit:\s*contain;/);
    assert.match(stylesCss, /\.player-controls\s*\{[\s\S]*?linear-gradient\(\s*to top,/);

    const btnOutlineBlock = stylesCss.match(/\.btn-outline\s*\{[^}]*\}/)?.[0] ?? "";
    assert.doesNotMatch(btnOutlineBlock, /backdrop-filter:/);

    const sourceChipBlock = stylesCss.match(/\.source-chip\s*\{[^}]*\}/)?.[0] ?? "";
    assert.doesNotMatch(sourceChipBlock, /backdrop-filter:/);

    const settingsDialogBlock = stylesCss.match(/\.settings-dialog\s*\{[^}]*\}/)?.[0] ?? "";
    assert.doesNotMatch(settingsDialogBlock, /backdrop-filter:/);
  });

  it("pulido familiar: sin parpadeos livePulse, sin cambio de font-weight al seleccionar chip, scrollbars discretos y skeleton de carga", () => {
    assert.doesNotMatch(stylesCss, /@keyframes\s+livePulse/);
    assert.doesNotMatch(stylesCss, /animation:\s*livePulse/);
    assert.doesNotMatch(stylesCss, /inset\s+3px\s+0\s+0/);
    assert.match(stylesCss, /\.channels\s*\{[\s\S]*?scrollbar-width:\s*thin;/);
    assert.match(stylesCss, /\.agenda-list\s*\{[\s\S]*?scrollbar-width:\s*thin;/);
    assert.match(stylesCss, /\.settings-body\s*\{[\s\S]*?scrollbar-width:\s*thin;/);
    assert.match(indexHtml, /class="boot-skeleton-stage"/);
    assert.match(indexHtml, /id="boot-status"/);
    assert.match(indexHtml, /Conectando con el servidor\.\.\./);
    assert.doesNotMatch(indexHtml, /class="sr-only">Conectando con el servidor/);

    const chipBase = stylesCss.match(/\.sections-bar button,\s*\.groups button\s*\{[^}]*\}/)?.[0] ?? "";
    const chipActive = stylesCss.match(/\.sections-bar button\[aria-pressed="true"\],\s*\.groups button\[aria-pressed="true"\]\s*\{[^}]*\}/)?.[0] ?? "";
    assert.match(chipBase, /font-weight:\s*550;/);
    assert.match(chipActive, /font-weight:\s*550;/);
  });

  it("Ajustes: diálogo flex sin sticky con scroll exclusivo en .settings-body y jerarquía con desplegables", () => {
    const dialogBlock = stylesCss.match(/\.settings-dialog\s*\{[^}]*\}/)?.[0] ?? "";
    const dialogOpenBlock = stylesCss.match(/\.settings-dialog\[open\]\s*\{[^}]*\}/)?.[0] ?? "";
    const headBlock = stylesCss.match(/\.settings-head\s*\{[^}]*\}/)?.[0] ?? "";
    const bodyBlock = stylesCss.match(/\.settings-body\s*\{[^}]*\}/)?.[0] ?? "";

    assert.match(dialogBlock, /overflow:\s*hidden;/);
    assert.match(dialogOpenBlock, /display:\s*flex;/);
    assert.match(dialogOpenBlock, /flex-direction:\s*column;/);
    assert.doesNotMatch(headBlock, /position:\s*sticky;/);
    assert.match(bodyBlock, /flex:\s*1\s+1\s+auto;/);
    assert.match(bodyBlock, /min-height:\s*0;/);
    assert.match(bodyBlock, /overflow-y:\s*auto;/);

    for (const id of [
      "admin-mini-player",
      "pc-volume-group",
      "pc-volume-hud",
      "channel-subgroups",
      "search-toggle",
      "search-box",
      "search-clear",
      "admin-back",
      "tab-admin",
      "panel-admin",
      "admin-panel-slot",
      "admin-tools",
      "settings-admin-slot",
      "link-tv-section",
      "session-drawer",
      "add-drawer",
      "import-drawer",
      "m3u-sources-drawer",
      "manage-channels-drawer",
      "catalog-check-drawer",
      "diagnostics-drawer",
    ]) {
      const matches = fullHtml.match(new RegExp(`id="${id}"`, "g")) ?? [];
      assert.equal(matches.length, 1, `Debe existir exactamente un #${id} en el shell montado`);
    }

    assert.doesNotMatch(fullHtml, /id="agenda-show-finished"/);
    assert.doesNotMatch(fullHtml, /id="agenda-filter-clear"/);

    const adminToolsPos = fullHtml.indexOf('id="admin-tools"');
    const accountsPos = fullHtml.indexOf('id="accounts-panel-slot"');
    const devicesPos = fullHtml.indexOf('id="devices-panel-slot"');
    const addPos = fullHtml.indexOf('id="add-drawer"');
    const linkTvPos = fullHtml.indexOf('id="link-tv-section"');
    const sessionPos = fullHtml.indexOf('id="session-drawer"');
    const settingsAdminSlotPos = fullHtml.indexOf('id="settings-admin-slot"');
    assert.ok(adminToolsPos > 0 && adminToolsPos < accountsPos);
    assert.ok(accountsPos < devicesPos);
    assert.ok(devicesPos < addPos);
    assert.ok(linkTvPos > 0 && linkTvPos < sessionPos);
    assert.ok(sessionPos < settingsAdminSlotPos);
  });

  it("copy público agnóstico, sin jerga 'diales' en UI, leyenda sólida y radios en escala, y observers liberados al cerrar sesión", () => {
    const renderChannelsTs = readFileSync(resolve(webRoot, "src/render-channels.ts"), "utf8");
    assert.doesNotMatch(renderChannelsTs, /Mostrar más diales|Ocultar más diales/i);
    assert.doesNotMatch(fullHtml, /hasta que cierres sesión/i);
    assert.doesNotMatch(combinedAppTs, /hasta que cierres sesión/i);
    assert.doesNotMatch(fullHtml, /Puedes cerrarla desde Ajustes\./);
    assert.doesNotMatch(combinedAppTs, /Puedes cerrarla desde Ajustes\./);
    assert.match(fullHtml, /mientras siga vigente\./);
    assert.match(combinedAppTs, /mientras siga vigente\./);
    assert.match(indexHtml, /Para entrar desde este dispositivo necesitas un enlace de invitación/);
    assert.doesNotMatch(indexHtml, /Para entrar desde este móvil/);
    assert.doesNotMatch(indexHtml, /tailscale|icloud|retransmisión privada/i);
    assert.doesNotMatch(mainTs, /tailscale|icloud|retransmisión privada/i);
    assert.match(fullHtml, /id="signal-legend"/);
    assert.match(fullHtml, /id="agenda-search"/);
    assert.match(stylesCss, /:root\[data-theme="light"\]\s+\.channel-logo/);
    assert.match(stylesCss, /\.settings-admin-slot:empty\s*\{[\s\S]*?display:\s*none;/);

    const legendOpenBlock = stylesCss.match(/\.signal-legend\[open\]\s*\{[^}]*\}/)?.[0] ?? "";
    assert.match(legendOpenBlock, /background:\s*var\(--surface\);/);
    assert.doesNotMatch(legendOpenBlock, /--glass-base/);

    const legendSwatchBlock = stylesCss.match(/\.signal-legend-swatch\s*\{[^}]*\}/)?.[0] ?? "";
    assert.match(legendSwatchBlock, /border-radius:\s*var\(--radius(?:-badge)?\);/);
    assert.doesNotMatch(legendSwatchBlock, /border-radius:\s*1px;/);

    assert.match(authAppTs, /stageStickyResizeObserver\?\.disconnect\(\)/);
    assert.match(authAppTs, /window\.removeEventListener\("resize", syncStageStickyHeight\)/);
  });
});
