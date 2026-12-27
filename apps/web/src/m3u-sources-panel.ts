import type { M3uSourceRecord } from "@bootleague/domain";
import { ApiError, type Api } from "./api.ts";

export type M3uSourcesPanelOptions = {
  form: HTMLFormElement;
  statusEl: HTMLElement;
  emptyEl: HTMLElement;
  listEl: HTMLElement;
  getApi: () => Api | null;
  onCatalogUpdated: (catalog: import("@bootleague/domain").Catalog) => void;
};

export type M3uSourcesPanel = {
  refresh(): Promise<void>;
  clear(): void;
};

const MADRID_FORMATTER = new Intl.DateTimeFormat("es-ES", {
  timeZone: "Europe/Madrid",
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

function formatTimestamp(iso: string): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso;
  return MADRID_FORMATTER.format(new Date(ms));
}

export function parseGroupFilterInput(raw: string): string[] {
  return raw
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
}

function describeStatus(source: M3uSourceRecord): string {
  if (source.lastStatus === "never") return "Sin actualizar todavía.";
  const when = source.lastRefreshedAt ? formatTimestamp(source.lastRefreshedAt) : "";
  if (source.lastStatus === "error") {
    return `Error (${when}): ${source.lastError ?? "fallo de descarga"}.`;
  }
  return `Actualizada (${when}): ${source.lastAddedChannels} canales, ${source.lastAddedSources} fuentes, ${source.lastSkipped} omitidas.`;
}

export function initM3uSourcesPanel(opts: M3uSourcesPanelOptions): M3uSourcesPanel {
  let sources: M3uSourceRecord[] = [];
  let busyId: string | null = null;
  let creating = false;
  let listSeq = 0;

  const submitBtn = opts.form.querySelector<HTMLButtonElement | HTMLInputElement>(
    'button[type="submit"], input[type="submit"]',
  );

  function syncCreateButton(): void {
    if (submitBtn) submitBtn.disabled = creating;
  }

  function setStatus(message: string): void {
    opts.statusEl.textContent = message;
  }

  function render(): void {
    syncCreateButton();
    opts.listEl.replaceChildren();
    opts.emptyEl.hidden = sources.length > 0;
    for (const source of sources) {
      const li = document.createElement("li");
      li.className = "m3u-source-row";

      const info = document.createElement("div");
      info.className = "m3u-source-info";

      const name = document.createElement("span");
      name.className = "m3u-source-name";
      name.textContent = source.name;

      const url = document.createElement("span");
      url.className = "m3u-source-meta";
      url.textContent = source.url;

      const meta = document.createElement("span");
      meta.className = "m3u-source-meta";
      const parts: string[] = [];
      if (source.groups.length > 0) parts.push(`Grupos: ${source.groups.join(", ")}`);
      parts.push(
        source.refreshIntervalMinutes !== null
          ? `Cada ${source.refreshIntervalMinutes} min`
          : "Solo manual",
      );
      meta.textContent = parts.join(" | ");

      const status = document.createElement("span");
      status.className = "m3u-source-meta";
      status.textContent = describeStatus(source);

      info.append(name, url, meta, status);

      const actions = document.createElement("div");
      actions.className = "m3u-source-actions";

      const refreshBtn = document.createElement("button");
      refreshBtn.type = "button";
      refreshBtn.className = "btn-outline";
      refreshBtn.textContent = busyId === source.id ? "Actualizando..." : "Actualizar ahora";
      refreshBtn.disabled = busyId !== null;
      refreshBtn.setAttribute("aria-label", `Actualizar ahora ${source.name}`);
      refreshBtn.addEventListener("click", () => {
        void handleRefresh(source.id);
      });

      const deleteBtn = document.createElement("button");
      deleteBtn.type = "button";
      deleteBtn.className = "btn-outline";
      deleteBtn.textContent = "Borrar";
      deleteBtn.disabled = busyId !== null;
      deleteBtn.setAttribute("aria-label", `Borrar ${source.name}`);
      deleteBtn.addEventListener("click", () => {
        void handleDelete(source.id);
      });

      actions.append(refreshBtn, deleteBtn);
      li.append(info, actions);
      opts.listEl.append(li);
    }
  }

  async function refresh(): Promise<void> {
    const api = opts.getApi();
    if (!api) return;
    const seq = ++listSeq;
    try {
      const result = await api.listM3uSources();
      if (seq !== listSeq) return;
      sources = result.sources;
      render();
    } catch (error) {
      if (seq !== listSeq) return;
      if (error instanceof ApiError && error.status === 403) {
        sources = [];
        render();
        return;
      }
      setStatus(error instanceof Error ? error.message : "No se pudieron cargar las fuentes M3U.");
    }
  }

  async function handleRefresh(id: string): Promise<void> {
    const api = opts.getApi();
    if (!api || busyId !== null) return;
    busyId = id;
    setStatus("Actualizando fuente M3U...");
    render();
    try {
      const result = await api.refreshM3uSource(id);
      listSeq += 1;
      sources = sources.map((item) => (item.id === id ? result.source : item));
      opts.onCatalogUpdated(result.catalog);
      setStatus(
        `Fuente actualizada: ${result.addedChannels} canales, ${result.addedSources} fuentes, ${result.skipped} omitidas.`,
      );
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "No se ha podido actualizar la fuente.");
      await refresh();
    } finally {
      busyId = null;
      render();
    }
  }

  async function handleDelete(id: string): Promise<void> {
    const api = opts.getApi();
    if (!api || busyId !== null) return;
    busyId = id;
    setStatus("");
    render();
    try {
      await api.removeM3uSource(id);
      listSeq += 1;
      sources = sources.filter((item) => item.id !== id);
      setStatus("Fuente eliminada.");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "No se ha podido borrar la fuente.");
    } finally {
      busyId = null;
      render();
    }
  }

  opts.form.addEventListener("submit", (event) => {
    event.preventDefault();
    const api = opts.getApi();
    if (!api || creating) return;
    const data = new FormData(opts.form);
    const name = String(data.get("name") ?? "").trim();
    const url = String(data.get("url") ?? "").trim();
    const groups = parseGroupFilterInput(String(data.get("groups") ?? ""));
    const rawInterval = String(data.get("refreshIntervalMinutes") ?? "").trim();
    const refreshIntervalMinutes = rawInterval ? Number(rawInterval) : null;

    creating = true;
    syncCreateButton();
    setStatus("");
    void api.createM3uSource({
      name,
      url,
      groups,
      refreshIntervalMinutes,
    }).then((result) => {
      listSeq += 1;
      sources = [...sources, result.source];
      opts.form.reset();
      setStatus("Fuente guardada.");
      render();
    }).catch((error: unknown) => {
      setStatus(error instanceof Error ? error.message : "No se ha podido guardar la fuente.");
    }).finally(() => {
      creating = false;
      syncCreateButton();
    });
  });

  render();

  return {
    refresh,
    clear() {
      listSeq += 1;
      sources = [];
      busyId = null;
      creating = false;
      setStatus("");
      opts.form.reset();
      render();
    },
  };
}
