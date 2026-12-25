import { moveFocus, type Slot } from "@bootleague/domain";
import { dom } from "./dom.ts";

export function bindFocusNavigation(settingsOpen: () => boolean): void {
  document.addEventListener("keydown", (event) => {
    if (settingsOpen()) return;

    if (event.key === "Escape") {
      if (event.target instanceof HTMLElement && event.target.matches("input, textarea, select")) {
        event.target.blur();
      }
      return;
    }

    const target = event.target;
    if (target instanceof HTMLElement && target.matches("input, textarea, select")) return;

    if ((event.key === "f" || event.key === "F") && !dom.app.hidden) {
      event.preventDefault();
      dom.fullscreenButton.click();
      return;
    }

    if (dom.app.hidden) return;
    const channelButtons = [...dom.channels.querySelectorAll<HTMLButtonElement>(".channel-play")];
    const groupButtons = [...dom.groups.querySelectorAll<HTMLButtonElement>("button")];
    const slot = slotFrom(target instanceof HTMLElement ? target : document.body, channelButtons, groupButtons);
    const next = moveFocus(slot, event.key, { groups: groupButtons.length, channels: channelButtons.length });
    if (!isNavKey(event.key) || sameSlot(slot, next)) return;
    event.preventDefault();
    focusSlot(next, channelButtons, groupButtons);
  });
}

function slotFrom(target: HTMLElement, channelButtons: HTMLButtonElement[], groupButtons: HTMLButtonElement[]): Slot {
  if (target === dom.search) return { zone: "search" };
  const groupIndex = groupButtons.indexOf(target as HTMLButtonElement);
  if (groupIndex >= 0) return { zone: "group", index: groupIndex };
  const channelIndex = channelButtons.indexOf(target as HTMLButtonElement);
  if (channelIndex >= 0) return { zone: "channel", index: channelIndex };
  if (target === dom.settingsOpen) return { zone: "add" };
  return { zone: "stage" };
}

function focusSlot(slot: Slot, channelButtons: HTMLButtonElement[], groupButtons: HTMLButtonElement[]) {
  if (slot.zone === "search") dom.search.focus();
  else if (slot.zone === "group") groupButtons[slot.index]?.focus();
  else if (slot.zone === "channel") channelButtons[slot.index]?.focus();
  else if (slot.zone === "add") dom.settingsOpen.focus();
  else (dom.stopButton.disabled ? dom.fullscreenButton : dom.stopButton).focus();
}

function sameSlot(left: Slot, right: Slot): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function isNavKey(key: string): boolean {
  return ["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight", "Home", "End"].includes(key);
}