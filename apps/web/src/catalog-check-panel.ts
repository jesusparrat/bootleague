import type {
  CatalogCheckChannelResult,
  CatalogCheckResponse,
  CatalogCheckStatus,
} from "@bootleague/domain";
import { ApiError, type Api } from "./api.ts";

export type CatalogCheckPanelOptions = {
  button: HTMLButtonElement;
  statusEl: HTMLElement;
  summaryEl: HTMLElement;
  listEl: HTMLElement;
  getApi: () => Api | null;
};

export type CatalogCheckPanel = {
  run(): Promise<void>;
  clear(): void;
};

const STATUS_LABELS: Record<CatalogCheckStatus, string> = {
  ok: "Disponible",
  unreachable: "No disponible",
  timeout: "Tiempo agotado",
  unsupported: "No compatible",
};

function formatSummary(result: CatalogCheckResponse): string {
  const { summary } = result;
  const unavailable = summary.unreachable + summary.timeout + summary.unsupported;
  const skipped = summary.skippedChannels + summary.skippedSources;
  const parts = [
    `Disponibles: ${summary.ok}`,
    `No disponibles: ${unavailable}`,
    `Omitidos: ${skipped}`,
  ];
  return `${parts.join(" | ")} (${summary.checkedChannels} canales, ${summary.checkedSources} fuentes comprobadas)`;
}

function formatChannelDetail(channel: CatalogCheckChannelResult): string {
  if (channel.sources.length === 0) {
    return "Sin fuentes comprobadas.";
  }
  const sourceDetails = channel.sources.map((src) => {
    const pieces: string[] = [src.kind === "hls" ? "HLS" : "AceStream"];
    pieces.push(STATUS_LABELS[src.status]);
    if (src.httpStatus !== null) pieces.push(`HTTP ${src.httpStatus}`);
    pieces.push(`${src.latencyMs} ms`);
    if (src.reason) pieces.push(src.reason);
    return pieces.join(" | ");
  });
  return sourceDetails.join(" / ");
}

function errorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 403) {
      return "Solo un administrador puede comprobar la disponibilidad del catálogo.";
    }
    if (error.status === 409) {
      return "Ya hay una comprobación en curso. Espera a que termine.";
    }
    return error.message;
  }
  return error instanceof Error
    ? error.message
    : "No se ha podido comprobar la disponibilidad del catálogo.";
}

export function initCatalogCheckPanel(opts: CatalogCheckPanelOptions): CatalogCheckPanel {
  let busy = false;
  let seq = 0;

  function setBusy(next: boolean): void {
    busy = next;
    opts.button.disabled = next;
    opts.button.textContent = next
      ? "Comprobando disponibilidad..."
      : "Comprobar disponibilidad del catálogo";
  }

  function renderResult(result: CatalogCheckResponse): void {
    opts.summaryEl.textContent = formatSummary(result);
    opts.summaryEl.hidden = false;
    opts.listEl.replaceChildren();

    if (result.channels.length === 0) {
      opts.statusEl.textContent = "No hay canales en el catálogo para comprobar.";
      return;
    }

    for (const channel of result.channels) {
      const li = document.createElement("li");
      li.className = "catalog-check-row";

      const info = document.createElement("div");
      info.className = "catalog-check-info";

      const name = document.createElement("span");
      name.className = "catalog-check-name";
      name.textContent = channel.name;

      const detail = document.createElement("span");
      detail.className = "catalog-check-meta";
      detail.textContent = formatChannelDetail(channel);

      info.append(name, detail);

      const badge = document.createElement("span");
      badge.className = `catalog-check-badge catalog-check-badge-${channel.status}`;
      badge.textContent = STATUS_LABELS[channel.status];

      li.append(info, badge);
      opts.listEl.append(li);
    }

    opts.statusEl.textContent = "Comprobación completada.";
  }

  async function run(): Promise<void> {
    const api = opts.getApi();
    if (!api || busy) return;
    const runSeq = ++seq;
    setBusy(true);
    opts.statusEl.textContent = "Comprobando disponibilidad del catálogo...";
    opts.summaryEl.textContent = "";
    opts.summaryEl.hidden = true;
    opts.listEl.replaceChildren();

    try {
      const result = await api.checkCatalog();
      if (runSeq !== seq) return;
      renderResult(result);
    } catch (error) {
      if (runSeq !== seq) return;
      opts.summaryEl.textContent = "";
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
      opts.summaryEl.hidden = true;
      opts.listEl.replaceChildren();
    },
  };
}
