export const APP_SHELL_MAST_TABS_HTML = `
<div id="desk-tabs" class="desk-tabs" role="tablist" aria-label="Vistas de la guía" hidden>
  <button
    type="button"
    id="tab-channels"
    role="tab"
    aria-selected="true"
    aria-controls="panel-channels"
    tabindex="0"
  >Canales</button>
  <button
    type="button"
    id="tab-agenda"
    hidden
    role="tab"
    aria-selected="false"
    aria-controls="panel-agenda"
    tabindex="-1"
  >Agenda</button>
</div>
`;

export const APP_SHELL_MAST_ACTIONS_HTML = `
<button
  type="button"
  id="tab-admin"
  class="btn-outline mast-admin-btn"
  aria-pressed="false"
  aria-controls="panel-admin"
  hidden
>
  <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true" focusable="false">
    <path d="M12 3l7 4v5c0 5-3.5 8-7 9-3.5-1-7-4-7-9V7l7-4z" />
  </svg>
  <span>Admin</span>
</button>
<button type="button" id="settings-open" class="btn-outline" hidden>Ajustes</button>
`;

export const APP_SHELL_APP_HTML = `
<div id="app" class="player-shell" data-player-layout="idle" data-desk-tab="channels" hidden>
  <div id="admin-mini-player" class="admin-mini-player" hidden>
    <div class="admin-mini-player-info">
      <span id="admin-mini-dot" class="admin-mini-dot" aria-hidden="true"></span>
      <span id="admin-mini-title" class="admin-mini-title"></span>
      <span id="admin-mini-status" class="admin-mini-status"></span>
    </div>
    <div class="admin-mini-player-actions">
      <button type="button" id="admin-mini-return" class="btn-solid btn-compact">Volver al vídeo</button>
      <button type="button" id="admin-mini-stop" class="btn-outline btn-compact">Parar</button>
    </div>
  </div>

  <section class="stage" id="stage" aria-labelledby="stage-title">
    <div class="frame" id="stage-frame">
      <video id="video" controls playsinline webkit-playsinline width="1280" height="720"></video>
      <span id="pc-volume-hud" class="pc-volume-hud" aria-hidden="true" hidden></span>
      <button type="button" id="fullscreen-exit" class="fullscreen-exit" hidden>Salir de pantalla completa</button>
      <div id="player-controls" class="player-controls" role="group" aria-label="Controles del reproductor" hidden>
        <button type="button" id="pc-play-pause" class="pc-btn" aria-label="Reproducir" title="Reproducir (Espacio)" data-state="paused">
          <svg class="pc-icon pc-icon-play" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">
            <path d="M8 5.5v13l10.5-6.5z" fill="currentColor" />
          </svg>
          <svg class="pc-icon pc-icon-pause" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">
            <rect x="6.5" y="5" width="4" height="14" rx="1" fill="currentColor" />
            <rect x="13.5" y="5" width="4" height="14" rx="1" fill="currentColor" />
          </svg>
        </button>
        <span id="pc-live" class="pc-live" hidden>DIRECTO</span>
        <span class="pc-spacer" aria-hidden="true"></span>
        <div id="pc-volume-group" class="pc-volume-group">
          <button type="button" id="pc-mute" class="pc-btn" aria-label="Silenciar" title="Silenciar (m)" aria-pressed="false" data-muted="false">
            <svg class="pc-icon pc-icon-sound" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">
              <path d="M5 9.5h3.5L13 5.5v13l-4.5-4H5z" fill="currentColor" />
              <path d="M16 9a4.5 4.5 0 0 1 0 6M18.5 6.5a8 8 0 0 1 0 11" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />
            </svg>
            <svg class="pc-icon pc-icon-muted" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">
              <path d="M5 9.5h3.5L13 5.5v13l-4.5-4H5z" fill="currentColor" />
              <path d="m16 9 5 6m0-6-5 6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />
            </svg>
          </button>
          <input id="pc-volume" class="pc-volume" type="range" min="0" max="1" step="0.05" value="1" aria-label="Volumen" />
        </div>
        <button type="button" id="fullscreen" class="pc-btn pc-fullscreen" aria-label="Pantalla completa" title="Pantalla completa (f)" aria-pressed="false" data-fullscreen="false">
          <svg class="pc-icon pc-icon-enter" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">
            <path d="M4.5 9.5V5.5a1 1 0 0 1 1-1h4M14.5 4.5h4a1 1 0 0 1 1 1v4M19.5 14.5v4a1 1 0 0 1-1 1h-4M9.5 19.5h-4a1 1 0 0 1-1-1v-4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
          <svg class="pc-icon pc-icon-exit" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">
            <path d="M9.5 4.5v4a1 1 0 0 1-1 1h-4M14.5 4.5v4a1 1 0 0 0 1 1h4M19.5 14.5h-4a1 1 0 0 0-1 1v4M4.5 14.5h4a1 1 0 0 1 1 1v4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        </button>
      </div>
      <div id="stage-overlay" class="stage-overlay" data-phase="idle">
        <p id="overlay-kicker" class="overlay-kicker">En espera</p>
        <p id="overlay-title" class="overlay-title">Elige un canal</p>
        <p id="overlay-detail" class="overlay-detail">Selecciona un canal o evento para abrir el directo.</p>
        <span id="overlay-rebuffer-pill" class="overlay-rebuffer-pill" aria-hidden="true" hidden>Esperando buffer...</span>
        <span id="overlay-rebuffer-status" class="sr-only" role="status" aria-live="polite" aria-atomic="true"></span>
        <div class="overlay-actions">
          <button type="button" id="overlay-play" class="btn-overlay" hidden>Reproducir ahora</button>
          <button type="button" id="overlay-settings" class="btn-overlay" hidden>Añadir o importar canales</button>
          <button type="button" id="overlay-retry" class="btn-overlay" hidden>Reintentar</button>
          <button type="button" id="overlay-next-source" class="btn-overlay-outline" hidden>Cambiar fuente</button>
        </div>
      </div>
    </div>

    <div class="stage-bar">
      <div class="stage-heading" id="stage-heading">
        <div class="stage-kicker-row">
          <p class="kicker" id="stage-kicker">En espera</p>
          <h2 id="stage-title">Elige un canal</h2>
          <p class="stage-peers" id="stage-peers" hidden></p>
        </div>
        <p id="stage-status" class="stage-status" role="status" aria-live="polite" aria-atomic="true" hidden></p>
      </div>
      <div class="stage-actions">
        <p class="clock" id="clock"></p>
        <button type="button" id="stop" class="btn-outline btn-compact" disabled>Parar</button>
      </div>
    </div>
  </section>

  <div id="sources-wrap" class="sources-wrap" hidden>
    <span class="sr-only" id="sources-label">Fuentes del canal</span>
    <button type="button" id="sources-toggle" class="sources-toggle" aria-expanded="false" aria-controls="sources-panel">
      <span class="sources-toggle-main">
        <span id="sources-toggle-dot" class="health-dot" data-tier="idle" aria-hidden="true"></span>
        <span id="sources-toggle-summary" class="sources-toggle-summary">Fuente 1 de 1</span>
      </span>
      <span id="sources-toggle-action" class="sources-toggle-action">Cambiar</span>
    </button>
    <div id="sources-panel" class="sources-panel" hidden>
      <div id="sources" class="sources" role="group" aria-labelledby="sources-label"></div>
    </div>
  </div>

  <section class="desk" aria-labelledby="desk-title">
    <div class="desk-top">
      <h1 id="desk-title">Canales</h1>
      <p id="channel-count" class="channel-count"></p>
    </div>
    <button type="button" id="continue-watching" class="btn-solid btn-continue btn-continue-bar" hidden>Continuar viendo</button>

    <div id="panel-channels" role="tabpanel" aria-labelledby="tab-channels">
      <div class="channels-toolbar">
        <div id="groups" class="groups" aria-label="Categorías de canales"></div>
        <button
          type="button"
          id="search-toggle"
          class="btn-outline search-toggle"
          aria-expanded="false"
          aria-controls="search-box"
          aria-label="Buscar canal"
          title="Buscar canal"
        >
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" focusable="false">
            <circle cx="11" cy="11" r="7" />
            <path d="m20 20-3.5-3.5" />
          </svg>
        </button>
      </div>
      <div id="search-box" class="search-box" hidden>
        <label class="sr-only" for="search">Buscar canal</label>
        <input id="search" type="search" placeholder="Buscar canal..." autocomplete="off" />
        <button
          type="button"
          id="search-clear"
          class="btn-outline search-clear"
          aria-label="Cerrar búsqueda"
          title="Cerrar búsqueda"
        >×</button>
      </div>
      <div id="channel-subgroups" class="channel-subgroups" role="group" aria-label="Subcategorías de canales" hidden></div>
      <details id="signal-legend" class="signal-legend" hidden>
        <summary class="signal-legend-toggle">Qué significan las barras de señal</summary>
        <div class="signal-legend-body">
          <p class="signal-legend-intro">Cada una de las 8 barras refleja una comprobación real reciente de la fuente, sin cifras estimadas.</p>
          <ul class="signal-legend-list">
            <li><span class="signal-legend-swatch" data-state="ok" aria-hidden="true"></span><span><strong>Correcta:</strong> la fuente respondió al abrirse.</span></li>
            <li><span class="signal-legend-swatch" data-state="warn" aria-hidden="true"></span><span><strong>Irregular:</strong> respondió solo en parte de las pruebas.</span></li>
            <li><span class="signal-legend-swatch" data-state="fail" aria-hidden="true"></span><span><strong>Fallo:</strong> no respondió en esa comprobación.</span></li>
            <li><span class="signal-legend-swatch" data-state="unchecked" aria-hidden="true"></span><span><strong>Sin probar:</strong> todavía no hay comprobación registrada.</span></li>
          </ul>
        </div>
      </details>
      <p id="empty" class="empty" hidden>Todavía no hay canales disponibles.</p>
      <p id="catalog-error" class="form-note" role="alert" hidden></p>
      <ul id="channels" class="channels"></ul>
      <div id="channels-more-wrap" class="channels-more-wrap" hidden>
        <button type="button" id="channels-more-btn" class="btn-outline channels-more-btn" aria-expanded="false"></button>
      </div>
      <p id="agenda-add-wrap" class="agenda-add-wrap" hidden>
        <button type="button" id="agenda-add-first" class="link-quiet">Añadir evento</button>
      </p>
    </div>

    <div id="panel-agenda" role="tabpanel" aria-labelledby="tab-agenda" hidden>
      <form id="agenda-filters" class="agenda-filters">
        <div class="agenda-search-row">
          <label class="sr-only" for="agenda-search">Buscar en la agenda</label>
          <input id="agenda-search" type="search" placeholder="Buscar equipo, competición o canal..." autocomplete="off" />
          <button
            type="button"
            id="agenda-search-clear"
            class="btn-outline agenda-search-clear"
            aria-label="Limpiar búsqueda de agenda"
            title="Limpiar búsqueda"
            hidden
          >×</button>
        </div>
        <div class="agenda-chips-bar">
          <div id="agenda-day-chips" class="agenda-day-chips" role="group" aria-label="Día"></div>
          <span class="agenda-chips-divider" aria-hidden="true"></span>
          <div id="agenda-sport-chips" class="agenda-sport-chips" role="group" aria-label="Deporte"></div>
        </div>
        <div id="agenda-competition-chips" class="agenda-competition-chips" role="group" aria-label="Competición" hidden></div>
      </form>

      <p id="agenda-error" class="form-note" role="alert" hidden></p>
      <p id="agenda-empty" class="empty" hidden>No hay eventos en la agenda para este filtro.</p>
      <ul id="agenda-list" class="agenda-list"></ul>

      <details id="agenda-create-details" class="agenda-drawer" hidden>
        <summary>Añadir evento</summary>
        <form id="agenda-create-form" class="agenda-form">
          <label>Deporte
            <select name="sport" required>
              <option value="football">Fútbol</option>
              <option value="nfl">NFL</option>
              <option value="f1">Fórmula 1</option>
              <option value="motogp">MotoGP</option>
              <option value="nba">NBA</option>
              <option value="tennis">Tenis</option>
              <option value="other">Otros</option>
            </select>
          </label>
          <label>Competición
            <input name="competition" required maxlength="80" autocomplete="off" />
          </label>
          <label>Título
            <input name="title" required maxlength="120" autocomplete="off" />
          </label>
          <div class="agenda-dates">
            <label>Fecha
              <input name="date" type="date" required />
            </label>
            <label>Hora en Madrid (opcional)
              <input name="time" type="time" />
            </label>
          </div>
          <label>Emisoras (separadas por coma)
            <input name="broadcasters" autocomplete="off" />
          </label>
          <button type="submit" class="btn-solid">Guardar evento</button>
          <p id="agenda-create-status" class="form-note" role="status"></p>
        </form>
      </details>

      <details id="agenda-import-details" class="agenda-drawer" hidden>
        <summary>Importar agenda JSON</summary>
        <form id="agenda-import-form" class="agenda-form">
          <label>Fuente
            <input name="source" value="manual" required maxlength="80" autocomplete="off" />
          </label>
          <label>Eventos JSON
            <textarea name="eventsJson" rows="5" spellcheck="false" required></textarea>
          </label>
          <button type="submit" class="btn-solid">Importar eventos</button>
          <p id="agenda-import-status" class="form-note" role="status"></p>
        </form>
      </details>
    </div>

    <section id="panel-admin" aria-label="Administración" hidden>
      <div class="admin-panel-head">
        <nav class="admin-quick-nav" aria-label="Accesos rápidos de administración">
          <button type="button" class="admin-quick-btn" data-admin-jump="accounts">Cuentas</button>
          <button type="button" class="admin-quick-btn" data-admin-jump="devices">Dispositivos</button>
          <button type="button" class="admin-quick-btn" data-admin-jump="channels">Canales y M3U</button>
          <button type="button" class="admin-quick-btn" data-admin-jump="diagnostics">Diagnóstico</button>
        </nav>
        <button type="button" id="admin-back" class="btn-outline btn-compact">Volver a la guía</button>
      </div>
      <div id="admin-panel-slot" class="admin-panel-slot">
        <div id="admin-tools" class="admin-tools" hidden>
          <div id="accounts-panel-slot" class="accounts-panel-slot" hidden></div>
          <div id="devices-panel-slot" class="devices-panel-slot" hidden></div>

          <details id="add-drawer" class="settings-drawer" hidden>
            <summary>Añadir un canal</summary>
            <form id="add" class="add settings-drawer-content">
              <h3 class="sr-only">Añadir un canal</h3>
              <label>Nombre
                <input name="name" required maxlength="80" autocomplete="off" />
              </label>
              <label>Grupo
                <input name="group" maxlength="40" autocomplete="off" />
              </label>
              <label>Identificador
                <input name="ace" required maxlength="80" spellcheck="false" autocapitalize="off" autocomplete="off" />
              </label>
              <label>Calidad
                <select name="quality">
                  <option value="">sin marcar</option>
                  <option>SD</option>
                  <option>HD</option>
                  <option>FHD</option>
                  <option>4K</option>
                </select>
              </label>
              <button type="submit" class="btn-outline">Añadir canal</button>
              <p id="add-error" class="form-note" role="alert"></p>
            </form>
          </details>

          <details id="import-drawer" class="settings-drawer" hidden>
            <summary>Importar una lista M3U</summary>
            <section class="import-section settings-drawer-content" aria-labelledby="import-title">
              <h3 id="import-title" class="sr-only">Importar una lista M3U</h3>
              <label class="file-pick">Cargar archivo .m3u
                <input id="import-file" type="file" accept=".m3u,.m3u8,text/plain" />
              </label>
              <form id="import-form" class="import-form">
                <label>O pega el texto de la lista
                  <textarea name="text" rows="5" spellcheck="false"></textarea>
                </label>
                <label>Filtro de grupos (opcional, separados por coma)
                  <input name="groups" type="text" autocomplete="off" />
                </label>
                <button type="submit" class="btn-outline">Incorporar lista</button>
                <p id="import-result" class="form-note" role="status"></p>
              </form>
            </section>
          </details>

          <details id="m3u-sources-drawer" class="settings-drawer" hidden>
            <summary>Fuentes M3U guardadas</summary>
            <div class="m3u-sources-block settings-drawer-content">
              <h4 id="m3u-sources-title" class="sr-only">Fuentes M3U guardadas</h4>
              <form id="m3u-source-form" class="import-form">
                <label>Nombre
                  <input name="name" type="text" required maxlength="80" autocomplete="off" />
                </label>
                <label>URL HTTPS
                  <input name="url" type="url" required placeholder="https://ejemplo.test/lista.m3u" autocomplete="off" />
                </label>
                <label>Filtro de grupos (opcional, separados por coma)
                  <input name="groups" type="text" autocomplete="off" />
                </label>
                <label>Actualización automática en minutos (opcional, mín. 15)
                  <input name="refreshIntervalMinutes" type="number" min="15" max="10080" step="1" autocomplete="off" />
                </label>
                <button type="submit" class="btn-outline">Guardar fuente</button>
                <p id="m3u-sources-status" class="form-note" role="status" aria-live="polite"></p>
              </form>
              <p id="m3u-sources-empty" class="form-note" hidden>No hay fuentes M3U guardadas.</p>
              <ul id="m3u-sources-list" class="m3u-sources-list" aria-labelledby="m3u-sources-title"></ul>
            </div>
          </details>

          <details id="manage-channels-drawer" class="settings-drawer" hidden>
            <summary>Gestionar canales</summary>
            <section class="manage-channels-section settings-drawer-content" aria-labelledby="manage-channels-title">
              <h3 id="manage-channels-title" class="sr-only">Gestionar canales</h3>
              <p id="manage-channels-empty" class="form-note" hidden>No hay canales guardados.</p>
              <ul id="manage-channels-list" class="manage-channels-list"></ul>
            </section>
          </details>

          <details id="catalog-check-drawer" class="settings-drawer" hidden>
            <summary>Comprobación del catálogo</summary>
            <div class="catalog-check-block settings-drawer-content">
              <h4 id="catalog-check-title" class="sr-only">Comprobación del catálogo</h4>
              <p class="form-note">En modo metadatos no se abren sesiones ni se reordena. En modo real se abre cada fuente en serie para verificar HTTP 200 y #EXTM3U, colocando primero las verificadas sin eliminar ninguna. Ninguno confirma reproducción real, peers ni estabilidad.</p>
              <div class="catalog-check-controls">
                <label class="sr-only" for="catalog-check-mode">Modo de comprobación</label>
                <select id="catalog-check-mode" class="catalog-check-mode">
                  <option value="metadata">Metadatos (sin abrir sesión)</option>
                  <option value="real">Real (HTTP 200 + #EXTM3U y reordena)</option>
                </select>
                <button type="button" id="catalog-check-run" class="btn-outline">Comprobar catálogo</button>
              </div>
              <p id="catalog-check-status" class="form-note" role="status" aria-live="polite"></p>
              <p id="catalog-check-summary" class="catalog-check-summary" hidden></p>
              <ul id="catalog-check-list" class="catalog-check-list" aria-labelledby="catalog-check-title"></ul>
            </div>
          </details>

          <details id="diagnostics-drawer" class="settings-drawer" hidden>
            <summary>Diagnóstico</summary>
            <section class="diagnostics-section settings-drawer-content" aria-labelledby="diagnostics-title">
              <h3 id="diagnostics-title" class="sr-only">Diagnóstico</h3>
              <p id="engine" class="engine">Comprobando el motor</p>
              <div id="diagnostics-panel" class="diagnostics-panel">
                <p class="form-note">Sin incidentes recientes.</p>
              </div>
            </section>
          </details>
        </div>
      </div>
    </section>
  </section>
</div>
`;

export const APP_SHELL_DIALOGS_HTML = `
<dialog id="settings-dialog" class="settings-dialog" aria-labelledby="settings-title">
  <div class="settings-head">
    <h2 id="settings-title">Ajustes</h2>
    <button type="button" id="settings-close" class="btn-outline">Cerrar</button>
  </div>
  <div class="settings-body">
    <section id="link-tv-section" class="link-tv-section" aria-labelledby="link-tv-section-title" hidden>
      <div class="link-tv-section-info">
        <h3 id="link-tv-section-title">Acceso en TV</h3>
        <p class="session-note">Vincula tu Android TV o Fire TV con su código de 8 caracteres.</p>
      </div>
      <div class="settings-actions">
        <button type="button" id="link-tv-open" class="btn-solid" hidden>Vincular TV</button>
      </div>
    </section>

    <details id="session-drawer" class="settings-drawer">
      <summary>Sesión y apariencia</summary>
      <section class="session-section settings-drawer-content" aria-labelledby="session-title">
        <h3 id="session-title" class="sr-only">Sesión y apariencia</h3>
        <p id="session-note" class="session-note">Tu sesión se mantiene activa en este navegador mientras siga vigente.</p>
        <div id="theme-swatches" class="theme-swatches" role="group" aria-label="Temas de color"></div>
        <div class="settings-actions">
          <button type="button" id="theme" class="btn-outline" hidden>Pasar a claro</button>
          <button type="button" id="signout" class="btn-outline" hidden>Salir</button>
          <button type="button" id="logout" class="btn-outline" hidden>Cerrar sesión</button>
        </div>
      </section>
    </details>

    <div id="settings-admin-slot" class="settings-admin-slot"></div>
  </div>
</dialog>

<dialog id="link-tv-dialog" class="settings-dialog pair-dialog" aria-labelledby="link-tv-dialog-title">
  <div class="settings-head">
    <h2 id="link-tv-dialog-title">Vincular TV</h2>
    <button type="button" id="link-tv-close" class="btn-outline">Cerrar</button>
  </div>
  <div class="settings-body">
    <p class="session-note">Abre BootLeague en tu Android TV o Fire TV y escribe aquí el código de 8 caracteres que aparece en la pantalla.</p>
    <form id="link-tv-form" class="gate">
      <label id="link-tv-account-wrap" hidden>Cuenta familiar
        <select id="link-tv-account" name="accountId"></select>
      </label>
      <label>Código de la TV (8 caracteres)
        <input id="link-tv-code" name="code" type="text" maxlength="32" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="K7M9-P4X2" required />
      </label>
      <label>Nombre de la tele (opcional)
        <input id="link-tv-name" name="deviceName" type="text" maxlength="80" autocomplete="off" placeholder="TV Salón" />
      </label>
      <button type="submit" id="link-tv-submit" class="btn-solid">Vincular TV</button>
      <p id="link-tv-status" class="form-note" role="status" aria-live="polite"></p>
    </form>
  </div>
</dialog>

<dialog id="channel-dialog" class="settings-dialog" aria-labelledby="channel-dialog-title">
  <div class="settings-head">
    <h2 id="channel-dialog-title">Editar canal</h2>
    <button type="button" id="channel-dialog-close" class="btn-outline">Cerrar</button>
  </div>
  <div class="settings-body">
    <form id="edit-channel-form" class="add">
      <h3>Datos del canal</h3>
      <label>Nombre
        <input name="name" required maxlength="80" autocomplete="off" />
      </label>
      <label>Grupo
        <input name="group" maxlength="40" autocomplete="off" />
      </label>
      <label>Emisora
        <input name="broadcaster" maxlength="60" autocomplete="off" />
      </label>
      <label>Alias (separados por coma)
        <input name="aliases" autocomplete="off" />
      </label>
      <fieldset class="sports-fieldset">
        <legend>Deportes</legend>
        <div id="edit-channel-sports" class="sports-grid"></div>
      </fieldset>
      <button type="submit" class="btn-solid">Guardar canal</button>
      <p id="edit-channel-status" class="form-note" role="status"></p>
    </form>

    <section class="import-section" aria-labelledby="edit-sources-title">
      <h3 id="edit-sources-title">Fuentes del canal</h3>
      <p id="edit-sources-status" class="form-note" role="alert"></p>
      <ul id="edit-sources-list" class="edit-sources-list"></ul>
    </section>

    <form id="add-source-form" class="add import-section">
      <h3>Añadir fuente al canal</h3>
      <label>Identificador
        <input name="ace" required maxlength="80" spellcheck="false" autocapitalize="off" autocomplete="off" />
      </label>
      <label>Etiqueta
        <input name="label" maxlength="40" autocomplete="off" />
      </label>
      <label>Calidad
        <select name="quality">
          <option value="">sin marcar</option>
          <option>SD</option>
          <option>HD</option>
          <option>FHD</option>
          <option>4K</option>
        </select>
      </label>
      <button type="submit" class="btn-solid">Añadir fuente</button>
      <p id="add-source-status" class="form-note" role="status"></p>
    </form>
  </div>
</dialog>
`;

export const APP_SHELL_FULL_HTML = [
  APP_SHELL_MAST_TABS_HTML,
  APP_SHELL_MAST_ACTIONS_HTML,
  APP_SHELL_APP_HTML,
  APP_SHELL_DIALOGS_HTML,
].join("\n");

/**
 * Monta en el DOM la interfaz autenticada una sola vez (idempotente).
 * La portada anónima (index.html) nunca incluye estos nodos hasta que existe sesión.
 */
export function ensureAppShellMounted(doc: Document = document): void {
  if (typeof doc.querySelector !== "function") return;
  if (doc.querySelector("#app")) return;
  const appSlot = doc.querySelector<HTMLElement>("#app-shell-slot");
  if (!appSlot) return;

  const mastId = doc.querySelector<HTMLElement>(".mast-id");
  if (mastId && !doc.querySelector("#desk-tabs")) {
    mastId.insertAdjacentHTML("beforeend", APP_SHELL_MAST_TABS_HTML);
  }

  const mastActions = doc.querySelector<HTMLElement>(".mast-actions");
  if (mastActions && !doc.querySelector("#settings-open")) {
    mastActions.insertAdjacentHTML("beforeend", APP_SHELL_MAST_ACTIONS_HTML);
  }

  appSlot.insertAdjacentHTML("beforebegin", APP_SHELL_APP_HTML);
  appSlot.remove();

  const dialogsSlot = doc.querySelector<HTMLElement>("#dialogs-slot");
  if (dialogsSlot && !doc.querySelector("#settings-dialog")) {
    dialogsSlot.insertAdjacentHTML("beforebegin", APP_SHELL_DIALOGS_HTML);
    dialogsSlot.remove();
  }

  const skipLink = doc.querySelector<HTMLAnchorElement>("a.skip");
  if (skipLink) {
    skipLink.setAttribute("href", "#stage");
    skipLink.textContent = "Saltar al vídeo";
  }

  const footerText = doc.querySelector<HTMLElement>("footer p");
  if (footerText) {
    footerText.textContent = "BootLeague no incluye listas ni identificadores. Las horas de la agenda se muestran en Madrid.";
  }
}
