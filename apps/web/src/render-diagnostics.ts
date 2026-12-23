import type { Incident } from "./diagnostics.ts";
import { clearIncidents, formatIncidentLabel } from "./diagnostics.ts";

const incidentClockFormatter = new Intl.DateTimeFormat("es-ES", {
  timeZone: "Europe/Madrid",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

/** Hora del incidente en `Europe/Madrid` como `HH:MM:SS`. */
export function formatIncidentClock(at: number): string {
  const parts = incidentClockFormatter.formatToParts(new Date(at));
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? "00";
  return `${get("hour")}:${get("minute")}:${get("second")}`;
}

export function renderDiagnosticsPanel(root: HTMLElement, incidents: readonly Incident[]): void {
  if (incidents.length === 0) {
    const empty = document.createElement("p");
    empty.className = "form-note";
    empty.textContent = "Sin incidentes recientes.";
    root.replaceChildren(empty);
    return;
  }

  const list = document.createElement("ul");
  list.className = "diagnostics-incidents";

  for (let i = incidents.length - 1; i >= 0; i -= 1) {
    const incident = incidents[i];
    if (!incident) continue;

    const item = document.createElement("li");
    item.className = "diagnostics-incident";

    const time = document.createElement("time");
    time.className = "diagnostics-incident-time";
    time.dateTime = new Date(incident.at).toISOString();
    time.textContent = formatIncidentClock(incident.at);

    const label = document.createElement("span");
    label.className = "diagnostics-incident-label";
    label.textContent = formatIncidentLabel(incident);

    item.append(time, label);

    if (incident.detail) {
      const detail = document.createElement("span");
      detail.className = "diagnostics-incident-detail";
      detail.textContent = incident.detail;
      item.append(detail);
    }

    list.append(item);
  }

  const clearBtn = document.createElement("button");
  clearBtn.type = "button";
  clearBtn.className = "btn-outline diagnostics-clear";
  clearBtn.textContent = "Limpiar diagnóstico";
  clearBtn.addEventListener("click", () => {
    clearIncidents();
  });

  root.replaceChildren(list, clearBtn);
}