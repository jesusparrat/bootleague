const ADMIN_TIMESTAMP_PARTS = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Madrid",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

/**
 * Formatea una marca de tiempo ISO-8601 en `YYYY-MM-DD HH:MM:SS` en zona horaria
 * explícita `Europe/Madrid`. Pensado exclusivamente para paneles de administración
 * (cuentas, dispositivos e invitaciones), nunca para la Agenda familiar.
 */
export function formatAdminTimestamp(iso: string): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso;
  const parts = ADMIN_TIMESTAMP_PARTS.formatToParts(new Date(ms));
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  const hour = get("hour") === "24" ? "00" : get("hour");
  return `${get("year")}-${get("month")}-${get("day")} ${hour}:${get("minute")}:${get("second")}`;
}
