import { formatMadridClock } from "@bootleague/domain";
import { dom } from "./dom.ts";

export function startClock(): void {
  tickClock();
  setInterval(tickClock, 30_000);
}

function tickClock(): void {
  const text = formatMadridClock(new Date());
  dom.clock.textContent = text;
  dom.clock.setAttribute("aria-label", `Hora de Madrid, ${text}`);
}