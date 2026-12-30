import { moveFocus, type Slot } from "@bootleague/domain";
import { dom } from "./dom.ts";

export function bindFocusNavigation(
  channelsInactive: () => boolean,
  dialogsOpen: () => boolean = channelsInactive,
): void {
  document.addEventListener("keydown", (event) => {
    if (dialogsOpen()) return;

    if (event.key === "Escape") {
      if (event.target instanceof HTMLElement && event.target.matches("input, textarea, select")) {
        event.target.blur();
      }
      return;
    }

    const target = event.target;
    if (target instanceof HTMLElement && target.matches("input, textarea, select, [contenteditable]")) return;

    if (!dom.app.hidden && target instanceof HTMLElement && target.getAttribute("role") === "tab") {
      const tabs = [...document.querySelectorAll<HTMLButtonElement>('.desk-tabs [role="tab"]')]
        .filter((tab) => !tab.hidden);
      const currentIndex = tabs.indexOf(target as HTMLButtonElement);
      if (currentIndex >= 0 && tabs.length > 1) {
        let nextIndex = currentIndex;
        if (event.key === "ArrowRight") nextIndex = (currentIndex + 1) % tabs.length;
        else if (event.key === "ArrowLeft") nextIndex = (currentIndex - 1 + tabs.length) % tabs.length;
        else if (event.key === "Home") nextIndex = 0;
        else if (event.key === "End") nextIndex = tabs.length - 1;
        else nextIndex = -1;

        if (nextIndex >= 0 && nextIndex !== currentIndex) {
          event.preventDefault();
          const nextTab = tabs[nextIndex];
          if (nextTab) {
            nextTab.focus();
            nextTab.click();
          }
          return;
        }
      }
    }

    if (channelsInactive()) return;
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
  if (target === dom.search || target === dom.searchToggle) return { zone: "search" };
  const groupIndex = groupButtons.indexOf(target as HTMLButtonElement);
  if (groupIndex >= 0) return { zone: "group", index: groupIndex };
  const channelIndex = channelButtons.indexOf(target as HTMLButtonElement);
  if (channelIndex >= 0) return { zone: "channel", index: channelIndex };
  if (target === dom.settingsOpen) return { zone: "add" };
  return { zone: "stage" };
}

function scrollFocusedIntoView(target: HTMLElement | undefined): void {
  if (!target || typeof target.scrollIntoView !== "function") return;
  const reduced = typeof window !== "undefined"
    && typeof window.matchMedia === "function"
    && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  target.scrollIntoView({
    inline: "nearest",
    block: "nearest",
    behavior: reduced ? "auto" : "smooth",
  });
}

function focusSlot(slot: Slot, channelButtons: HTMLButtonElement[], groupButtons: HTMLButtonElement[]) {
  if (slot.zone === "search") {
    if (dom.searchBox?.hidden && dom.searchToggle) {
      dom.searchToggle.focus();
    } else {
      dom.search.focus();
    }
  } else if (slot.zone === "group") {
    const target = groupButtons[slot.index];
    target?.focus();
    scrollFocusedIntoView(target);
  } else if (slot.zone === "channel") {
    const target = channelButtons[slot.index];
    target?.focus();
    scrollFocusedIntoView(target);
  } else if (slot.zone === "add") dom.settingsOpen.focus();
  else (dom.stopButton.disabled ? dom.fullscreenButton : dom.stopButton).focus();
}

function sameSlot(left: Slot, right: Slot): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function isNavKey(key: string): boolean {
  return ["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight", "Home", "End"].includes(key);
}