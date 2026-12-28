import type {
  CatalogCheckChannelResult,
  CatalogCheckMode,
  CatalogCheckResponse,
  CatalogCheckStatus,
} from "@bootleague/domain";
import { ApiError, type Api } from "./api.ts";

export type CatalogCheckPanelOptions = {
  button: HTMLButtonElement;
  modeSelect?: HTMLSelectElement;
  statusEl: HTMLElement;
  summaryEl: HTMLElement;
  listEl: HTMLElement;
  getApi: () => Api | null;
  onCatalogReordered?: () => void | Promise<void>;
};

export type CatalogCheckPanel = {
  run(): Promise<void>;
  clear(): void;
};

const OK_LABEL_BY_MODE: Record<CatalogCheckMode, string> = {
  metadata: "Motor accesible, hash válido",
  real: "Manifiesto OK",
};

const MODE_TAG_BY_MODE: Record<CatalogCheckMode, string> = {
  metadata: "Metadatos (sin abrir sesión)",
  real: "Real (HTTP 200 + #EXTM3U)",
};

const MODE_NOTE_BY_MODE: Record<CatalogCheckMode, string> = {
  metadata: "No confirma reproducción real, peers ni estabilidad.",
  real: "Solo confirma HTTP 200 y #EXTM3U; no confirma reproducción real, peers ni estabilidad.",
};

function effectiveMode(mode: CatalogCheckMode | undefined): CatalogCheckMode {
  return mode === "real" ? "real" : "metadata";
}

function statusLabel(status: CatalogCheckStatus, mode: CatalogCheckMode): string {
  switch (status) {
    case "ok":
      return OK_LABEL_BY_MODE[mode];
    case "unreachable":
      return "No disponible";
    case "timeout":
      return "Tiempo agotado";
    case "unsupported":
      return "No compatible";
  }
}

function formatSummary(result: CatalogCheckResponse, mode: CatalogCheckMode): string {
  const { summary } = result;
  const unavailable = summary.unreachable + summary.timeout + summary.unsupported;
  const skipped = summary.skippedChannels + summary.skippedSources;
  const parts = [
    `${MODE_TAG_BY_MODE[mode]}`,
    `${OK_LABEL_BY_MODE[mode]}: ${summary.ok}`,
    `No disponibles: ${unavailable}`,
    `Omitidos: ${skipped}`,
  ];
  let line = `${parts.join(" | ")} (${summary.checkedChannels} canales, ${summary.checkedSources} fuentes comprobadas). ${MODE_NOTE_BY_MODE[mode]}`;
  if (mode === "real" && result.reordered) {
    line += " Fuentes reordenadas: las verificadas primero.";
  }
  return line;
}

function formatSourceResult(
  src: {
    kind: "hls" | "acestream";
    status: CatalogCheckStatus;
    httpStatus: number | null;
    latencyMs: number;
    reason: string | null;
  },
  mode: CatalogCheckMode,
): string {
  const pieces: string[] = [src.kind === "hls" ? "HLS" : "AceStream"];
  pieces.push(statusLabel(src.status, mode));
  if (src.httpStatus !== null) pieces.push(`HTTP ${src.httpStatus}`);
  pieces.push(`${src.latencyMs} ms`);
  if (src.reason) pieces.push(src.reason);
  return pieces.join(" | ");
}

function formatChannelDetail(
  channel: CatalogCheckChannelResult,
  mode: CatalogCheckMode,
): string {
  const finalIds = channel.finalSourceIds;
  if (finalIds !== undefined) {
    const byId = new Map(channel.sources.map((src) => [src.sourceId, src]));
    const parts: string[] = [];
    const seen = new Set<string>();
    for (const id of finalIds) {
      const src = byId.get(id);
      if (src) {
        parts.push(formatSourceResult(src, mode));
        seen.add(id);
      } else {
        parts.push("Sin comprobar en esta ejecución");
      }
    }
    for (const src of channel.sources) {
      if (!seen.has(src.sourceId)) {
        parts.push(`${formatSourceResult(src, mode)} (eliminada durante la comprobación)`);
      }
    }
    return parts.length > 0 ? parts.join(" / ") : "Sin fuentes comprobadas.";
  }
  if (channel.sources.length === 0) {
    return "Sin fuentes comprobadas.";
  }
  return channel.sources.map((src) => formatSourceResult(src, mode)).join(" / ");
}

function errorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 403) {
      return "Solo un administrador puede comprobar el catálogo.";
    }
    if (error.status === 409) {
      if (error.code === "catalog_check_playback_active") {
        return error.message;
      }
      return "Ya hay una comprobación en curso. Espera a que termine.";
    }
    return error.message;
  }
  return error instanceof Error
    ? error.message
    : "No se ha podido comprobar el catálogo.";
}

export function initCatalogCheckPanel(opts: CatalogCheckPanelOptions): CatalogCheckPanel {
  let busy = false;
  let seq = 0;

  function selectedMode(): CatalogCheckMode {
    return opts.modeSelect?.value === "real" ? "real" : "metadata";
  }

  function setBusy(next: boolean): void {
    busy = next;
    opts.button.disabled = next;
    if (opts.modeSelect) opts.modeSelect.disabled = next;
    opts.button.textContent = next
      ? "Comprobando catálogo..."
      : "Comprobar catálogo";
  }

  function renderResult(result: CatalogCheckResponse): void {
    const mode = effectiveMode(result.mode);
    opts.summaryEl.textContent = formatSummary(result, mode);
    opts.summaryEl.dataset.checkMode = mode;
    opts.summaryEl.hidden = false;
    opts.listEl.replaceChildren();

    if (result.channels.length === 0) {
      opts.statusEl.textContent = "No hay canales en el catálogo para comprobar.";
      return;
    }

    for (const channel of result.channels) {
      const li = document.createElement("li");
      li.className = `catalog-check-row catalog-check-row-${mode}`;
      li.dataset.checkMode = mode;

      const info = document.createElement("div");
      info.className = "catalog-check-info";

      const name = document.createElement("span");
      name.className = "catalog-check-name";
      name.textContent = channel.name;

      const modeTag = document.createElement("span");
      modeTag.className = `catalog-check-mode-tag catalog-check-mode-${mode}`;
      modeTag.textContent = MODE_TAG_BY_MODE[mode];

      const detail = document.createElement("span");
      detail.className = "catalog-check-meta";
      detail.textContent = formatChannelDetail(channel, mode);

      info.append(name, modeTag, detail);

      const badge = document.createElement("span");
      badge.className = `catalog-check-badge catalog-check-badge-${channel.status} catalog-check-badge-mode-${mode}`;
      badge.textContent = statusLabel(channel.status, mode);

      li.append(info, badge);
      opts.listEl.append(li);
    }

    opts.statusEl.textContent = mode === "real" && result.reordered
      ? "Comprobación real completada. Catálogo reordenado con las fuentes verificadas primero."
      : mode === "real"
        ? "Comprobación real completada."
        : "Comprobación de metadatos completada.";
  }

  async function run(): Promise<void> {
    const api = opts.getApi();
    if (!api || busy) return;
    const mode = selectedMode();
    const runSeq = ++seq;
    setBusy(true);
    opts.statusEl.textContent = mode === "real"
      ? "Comprobando manifiestos reales en serie..."
      : "Comprobando metadatos del catálogo...";
    opts.summaryEl.textContent = "";
    delete opts.summaryEl.dataset.checkMode;
    opts.summaryEl.hidden = true;
    opts.listEl.replaceChildren();

    try {
      const result = await api.checkCatalog({ mode });
      if (runSeq !== seq) return;
      renderResult(result);
      if (effectiveMode(result.mode) === "real" && result.reordered && opts.onCatalogReordered) {
        try {
          await opts.onCatalogReordered();
        } catch {
          // No ocultar el resultado de la comprobación si falla el refresco de la vista.
        }
      }
    } catch (error) {
      if (runSeq !== seq) return;
      opts.summaryEl.textContent = "";
      delete opts.summaryEl.dataset.checkMode;
      opts.summaryEl.hidden = true;
      opts.listEl.replaceChildren();
      opts.statusEl.textContent = errorMessage(error);
    } finally {
      if (runSeq === seq) {
        setBusy(false);
      }
    }
  }

  opts.button.addEventListener("click", () => {
    void run();
  });

  setBusy(false);

  return {
    run,
    clear() {
      seq += 1;
      setBusy(false);
      opts.statusEl.textContent = "";
      opts.summaryEl.textContent = "";
      delete opts.summaryEl.dataset.checkMode;
      opts.summaryEl.hidden = true;
      opts.listEl.replaceChildren();
    },
  };
}
