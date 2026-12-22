import { groupCounts } from "@bootlyga/domain";
import type { AppState } from "./app-state.ts";
import { visibleChannels } from "./catalog-view.ts";
import { dom } from "./dom.ts";

export type ChannelListActions = {
  onPlayChannel(channelId: string, sourceId: string): void;
  onRemoveChannel(id: string): void;
};

export function renderList(state: AppState, actions: ChannelListActions): void {
  const visible = visibleChannels(state);
  const names = groupCounts(state.catalog.channels);
  dom.channelCount.textContent = `${visible.length} de ${state.catalog.channels.length}`;

  dom.groups.replaceChildren();
  const all = chip("Todos", state.catalog.channels.length, state.group === "Todos");
  all.addEventListener("click", () => {
    state.group = "Todos";
    renderList(state, actions);
  });
  dom.groups.append(all);
  for (const item of names) {
    const button = chip(item.name, item.count, state.group === item.name);
    button.addEventListener("click", () => {
      state.group = item.name;
      renderList(state, actions);
    });
    dom.groups.append(button);
  }

  dom.channels.replaceChildren();
  const nothing = state.catalog.channels.length === 0;
  dom.empty.hidden = visible.length > 0;
  dom.empty.textContent = nothing
    ? "No hay canales en este aparato. Ábrelos desde Ajustes."
    : "Ningún canal coincide con la búsqueda.";
  dom.catalogError.hidden = true;

  for (const item of visible) {
    const row = document.createElement("li");
    row.className = item.channel.id === state.activeChannelId ? "channel is-on" : "channel";

    const play = document.createElement("button");
    play.type = "button";
    play.className = "channel-play";
    const name = document.createElement("span");
    name.className = "channel-name";
    name.textContent = item.channel.name;
    const meta = document.createElement("span");
    meta.className = "channel-meta";
    const sourceLabel = item.sources.length > 1 ? `${item.sources.length} fuentes` : null;
    meta.textContent = [item.primary.quality, item.channel.group, sourceLabel].filter(Boolean).join(" · ");
    play.append(name, meta);
    play.addEventListener("click", () => {
      actions.onPlayChannel(item.channel.id, item.primary.id);
    });

    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "channel-remove";
    remove.textContent = state.pendingRemove === item.channel.id ? "Confirmar" : "Quitar";
    remove.addEventListener("click", () => {
      actions.onRemoveChannel(item.channel.id);
    });

    row.append(play, remove);
    dom.channels.append(row);
  }
}

function chip(name: string, count: number, pressed: boolean): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.setAttribute("aria-pressed", pressed ? "true" : "false");
  button.textContent = `${name} ${count}`;
  return button;
}