import { QUALITIES, SPORTS, type Quality, type Source, type Sport } from "@bootleague/domain";
import { formatSourceHealth, parseCsvList, sportLabel } from "./agenda-helpers.ts";
import type { AppState } from "./app-state.ts";
import { dom } from "./dom.ts";

export type ChannelEditorCallbacks = {
  onCatalogUpdated(): void;
  onBeforeOpen?(dialog: HTMLDialogElement): void;
  onAfterOpen?(dialog: HTMLDialogElement): void;
};

export function initChannelEditor(state: AppState, callbacks: ChannelEditorCallbacks): {
  open(channelId: string): void;
  close(): void;
} {
  dom.channelDialogClose.addEventListener("click", close);

  dom.editChannelForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const channelId = state.editingChannelId;
    if (!state.api || !channelId) return;
    const data = new FormData(dom.editChannelForm);
    const sports = data.getAll("sports").map(String).filter((item): item is Sport =>
      (SPORTS as readonly string[]).includes(item),
    );
    dom.editChannelStatus.textContent = "";
    void state.api.updateChannel(channelId, {
      name: String(data.get("name") ?? ""),
      group: String(data.get("group") ?? ""),
      broadcaster: String(data.get("broadcaster") ?? "").trim() || null,
      aliases: parseCsvList(String(data.get("aliases") ?? "")),
      sports,
    }).then((result) => {
      state.catalog = result.catalog;
      dom.editChannelStatus.textContent = "Canal actualizado.";
      renderEditor(channelId);
      callbacks.onCatalogUpdated();
    }).catch((error: unknown) => {
      dom.editChannelStatus.textContent = error instanceof Error ? error.message : "No se ha podido guardar el canal.";
    });
  });

  dom.addSourceForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const channelId = state.editingChannelId;
    if (!state.api || !channelId) return;
    const data = new FormData(dom.addSourceForm);
    const qualityRaw = String(data.get("quality") ?? "");
    dom.addSourceStatus.textContent = "";
    dom.editSourcesStatus.textContent = "";
    void state.api.addChannelSource(channelId, {
      acestreamId: String(data.get("ace") ?? ""),
      label: String(data.get("label") ?? "").trim() || null,
      quality: qualityRaw ? (qualityRaw as Quality) : null,
    }).then((result) => {
      state.catalog = result.catalog;
      dom.addSourceForm.reset();
      dom.addSourceStatus.textContent = "Fuente añadida.";
      renderEditor(channelId);
      callbacks.onCatalogUpdated();
    }).catch((error: unknown) => {
      dom.addSourceStatus.textContent = error instanceof Error ? error.message : "No se ha podido añadir la fuente.";
    });
  });

  function orderedChannelSources(channelId: string): Source[] {
    return state.catalog.sources
      .filter((source) => source.channelId === channelId)
      .sort((a, b) => (a.priority !== b.priority ? a.priority - b.priority : a.id.localeCompare(b.id)));
  }

  function renderEditor(channelId: string) {
    const channel = state.catalog.channels.find((item) => item.id === channelId);
    if (!channel) {
      close();
      return;
    }

    const nameInput = dom.editChannelForm.elements.namedItem("name") as HTMLInputElement;
    const groupInput = dom.editChannelForm.elements.namedItem("group") as HTMLInputElement;
    const broadcasterInput = dom.editChannelForm.elements.namedItem("broadcaster") as HTMLInputElement;
    const aliasesInput = dom.editChannelForm.elements.namedItem("aliases") as HTMLInputElement;
    nameInput.value = channel.name;
    groupInput.value = channel.group;
    broadcasterInput.value = channel.broadcaster ?? "";
    aliasesInput.value = channel.aliases.join(", ");

    dom.editChannelSports.replaceChildren();
    for (const sport of SPORTS) {
      const label = document.createElement("label");
      label.className = "sport-check";
      const input = document.createElement("input");
      input.type = "checkbox";
      input.name = "sports";
      input.value = sport;
      input.checked = channel.sports.includes(sport);
      const text = document.createElement("span");
      text.textContent = sportLabel(sport);
      label.append(input, text);
      dom.editChannelSports.append(label);
    }

    renderSources(channelId);
  }

  function renderSources(channelId: string) {
    const sources = orderedChannelSources(channelId);
    dom.editSourcesList.replaceChildren();

    sources.forEach((source, index) => {
      const item = document.createElement("li");
      item.className = "edit-source-row";

      const head = document.createElement("div");
      head.className = "edit-source-head";
      const badge = document.createElement("span");
      badge.className = "edit-source-title";
      badge.textContent = `Fuente ${index + 1} · ${source.acestreamId.slice(0, 8)}`;
      const health = document.createElement("span");
      health.className = "source-health-badge";
      health.textContent = formatSourceHealth(source.health, false);
      head.append(badge, health);

      const fields = document.createElement("div");
      fields.className = "edit-source-fields";

      const labelWrap = document.createElement("label");
      labelWrap.textContent = "Etiqueta";
      const labelInput = document.createElement("input");
      labelInput.type = "text";
      labelInput.maxLength = 40;
      labelInput.value = source.label ?? "";
      labelInput.setAttribute("aria-label", `Etiqueta fuente ${index + 1}`);
      labelWrap.append(labelInput);

      const qualityWrap = document.createElement("label");
      qualityWrap.textContent = "Calidad";
      const qualitySelect = document.createElement("select");
      qualitySelect.setAttribute("aria-label", `Calidad fuente ${index + 1}`);
      const emptyOpt = document.createElement("option");
      emptyOpt.value = "";
      emptyOpt.textContent = "sin marcar";
      qualitySelect.append(emptyOpt);
      for (const quality of QUALITIES) {
        const opt = document.createElement("option");
        opt.value = quality;
        opt.textContent = quality;
        qualitySelect.append(opt);
      }
      qualitySelect.value = source.quality ?? "";
      qualityWrap.append(qualitySelect);

      fields.append(labelWrap, qualityWrap);

      const actions = document.createElement("div");
      actions.className = "edit-source-actions";

      const saveBtn = document.createElement("button");
      saveBtn.type = "button";
      saveBtn.className = "btn-outline";
      saveBtn.textContent = "Guardar";
      saveBtn.addEventListener("click", () => {
        if (!state.api) return;
        dom.editSourcesStatus.textContent = "";
        const qualityVal = qualitySelect.value;
        void state.api.updateSource(source.id, {
          label: labelInput.value.trim() || null,
          quality: qualityVal ? (qualityVal as Quality) : null,
        }).then((result) => {
          state.catalog = result.catalog;
          dom.editSourcesStatus.textContent = `Fuente ${index + 1} actualizada.`;
          renderSources(channelId);
          callbacks.onCatalogUpdated();
        }).catch((error: unknown) => {
          dom.editSourcesStatus.textContent = error instanceof Error ? error.message : "No se ha podido actualizar la fuente.";
        });
      });

      const upBtn = document.createElement("button");
      upBtn.type = "button";
      upBtn.className = "btn-outline";
      upBtn.textContent = "Subir";
      upBtn.disabled = index === 0;
      upBtn.addEventListener("click", () => {
        void moveSource(channelId, sources, index, index - 1);
      });

      const downBtn = document.createElement("button");
      downBtn.type = "button";
      downBtn.className = "btn-outline";
      downBtn.textContent = "Bajar";
      downBtn.disabled = index === sources.length - 1;
      downBtn.addEventListener("click", () => {
        void moveSource(channelId, sources, index, index + 1);
      });

      const deleteBtn = document.createElement("button");
      deleteBtn.type = "button";
      deleteBtn.className = "btn-outline";
      deleteBtn.textContent = "Borrar";
      deleteBtn.setAttribute("aria-label", `Borrar fuente ${index + 1}`);
      deleteBtn.addEventListener("click", () => {
        if (!state.api) return;
        dom.editSourcesStatus.textContent = "";
        void state.api.removeSource(source.id).then((result) => {
          state.catalog = result.catalog;
          dom.editSourcesStatus.textContent = "Fuente eliminada.";
          renderSources(channelId);
          callbacks.onCatalogUpdated();
        }).catch((error: unknown) => {
          dom.editSourcesStatus.textContent = error instanceof Error
            ? error.message
            : "No se ha podido borrar la fuente.";
        });
      });

      actions.append(saveBtn, upBtn, downBtn, deleteBtn);
      item.append(head, fields, actions);
      dom.editSourcesList.append(item);
    });
  }

  async function moveSource(channelId: string, sources: Source[], fromIndex: number, toIndex: number) {
    if (!state.api || toIndex < 0 || toIndex >= sources.length) return;
    const ids = sources.map((item) => item.id);
    const [moved] = ids.splice(fromIndex, 1);
    if (!moved) return;
    ids.splice(toIndex, 0, moved);
    dom.editSourcesStatus.textContent = "";
    try {
      const result = await state.api.reorderChannelSources(channelId, ids);
      state.catalog = result.catalog;
      dom.editSourcesStatus.textContent = "Orden de fuentes guardado.";
      renderSources(channelId);
      callbacks.onCatalogUpdated();
    } catch (error) {
      dom.editSourcesStatus.textContent = error instanceof Error
        ? error.message
        : "No se ha podido cambiar el orden.";
    }
  }

  function open(channelId: string) {
    state.editingChannelId = channelId;
    dom.editChannelStatus.textContent = "";
    dom.editSourcesStatus.textContent = "";
    dom.addSourceStatus.textContent = "";
    dom.addSourceForm.reset();
    renderEditor(channelId);
    if (!dom.channelDialog.open) {
      callbacks.onBeforeOpen?.(dom.channelDialog);
      dom.channelDialog.showModal();
      callbacks.onAfterOpen?.(dom.channelDialog);
    }
  }

  function close() {
    state.editingChannelId = null;
    if (dom.channelDialog.open) dom.channelDialog.close();
  }

  return { open, close };
}
