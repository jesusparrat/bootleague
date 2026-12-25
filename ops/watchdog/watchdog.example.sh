#!/usr/bin/env bash
# Vigilancia en el HOST (cron/systemd). No montes /var/run/docker.sock en un contenedor para esto.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"

DRY_RUN=0
if [[ "${1:-}" == "--dry-run" ]]; then
  DRY_RUN=1
fi

BOOTLYGA_DIR="${BOOTLYGA_DIR:-${REPO_ROOT}}"
COMPOSE_FILE_BASE="${COMPOSE_FILE_BASE:-${BOOTLYGA_DIR}/compose.yaml}"
COMPOSE_FILE_ENGINE="${COMPOSE_FILE_ENGINE:-${BOOTLYGA_DIR}/compose.engine.yaml}"
COMPOSE_FILE_GLUETUN="${COMPOSE_FILE_GLUETUN:-${BOOTLYGA_DIR}/compose.gluetun.example.yaml}"
GATEWAY_READY_URL="${GATEWAY_READY_URL:-http://127.0.0.1:8080/health/ready}"
LOCK_FILE="${LOCK_FILE:-/var/run/bootlyga-watchdog.lock}"
LOG_FILE="${LOG_FILE:-/var/log/bootlyga-watchdog.log}"
COOLDOWN_SEC="${COOLDOWN_SEC:-300}"
MAX_RESTARTS="${MAX_RESTARTS:-3}"
RESTART_WINDOW_SEC="${RESTART_WINDOW_SEC:-3600}"
STATE_DIR="${STATE_DIR:-/var/lib/bootlyga-watchdog}"
LAST_RESTART_FILE="${STATE_DIR}/last_restart_epoch"
RESTART_COUNT_FILE="${STATE_DIR}/restart_count"
WINDOW_START_FILE="${STATE_DIR}/window_start_epoch"

log() {
  local line="[$(date -u +%Y-%m-%dT%H:%M:%SZ)] $*"
  echo "${line}"
  if [[ -w "$(dirname "${LOG_FILE}")" ]] 2>/dev/null; then
    echo "${line}" >>"${LOG_FILE}"
  fi
}

compose_cmd() {
  local -a files=(-f "${COMPOSE_FILE_BASE}")
  if [[ -f "${COMPOSE_FILE_ENGINE}" ]]; then
    files+=(-f "${COMPOSE_FILE_ENGINE}")
  fi
  if [[ "${GLUETUN_OVERLAY:-}" == "1" ]] && [[ -f "${COMPOSE_FILE_GLUETUN}" ]]; then
    files+=(-f "${COMPOSE_FILE_GLUETUN}")
  fi
  docker compose "${files[@]}" "$@"
}

container_health() {
  local service="$1"
  local cid
  cid="$(compose_cmd ps -q "${service}" 2>/dev/null | head -n1 || true)"
  if [[ -z "${cid}" ]]; then
    echo "missing"
    return
  fi
  docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "${cid}" 2>/dev/null || echo "unknown"
}

gateway_ready() {
  local code
  code="$(curl -fsS -o /dev/null -w '%{http_code}' --connect-timeout 5 --max-time 15 "${GATEWAY_READY_URL}" 2>/dev/null || echo "000")"
  [[ "${code}" == "200" ]]
}

read_epoch_file() {
  local f="$1"
  local default="${2:-0}"
  if [[ -f "${f}" ]]; then
    cat "${f}"
  else
    echo "${default}"
  fi
}

write_epoch_file() {
  local f="$1"
  local v="$2"
  mkdir -p "$(dirname "${f}")"
  echo "${v}" >"${f}"
}

can_restart() {
  local now="$1"
  local last
  last="$(read_epoch_file "${LAST_RESTART_FILE}" 0)"
  if (( now - last < COOLDOWN_SEC )); then
    log "Enfriamiento activo (${COOLDOWN_SEC}s). Último reinicio hace $((now - last))s."
    return 1
  fi

  local window_start count
  window_start="$(read_epoch_file "${WINDOW_START_FILE}" "${now}")"
  count="$(read_epoch_file "${RESTART_COUNT_FILE}" 0)"
  if (( now - window_start > RESTART_WINDOW_SEC )); then
    window_start="${now}"
    count=0
    write_epoch_file "${WINDOW_START_FILE}" "${window_start}"
    write_epoch_file "${RESTART_COUNT_FILE}" 0
  fi
  if (( count >= MAX_RESTARTS )); then
    log "ALERTA: límite de reinicios alcanzado (${count}/${MAX_RESTARTS} en ${RESTART_WINDOW_SEC}s). No se reinicia. Revisa manualmente."
    return 1
  fi
  return 0
}

record_restart() {
  local now="$1"
  local count
  count="$(read_epoch_file "${RESTART_COUNT_FILE}" 0)"
  write_epoch_file "${LAST_RESTART_FILE}" "${now}"
  write_epoch_file "${RESTART_COUNT_FILE}" $((count + 1))
}

do_restart() {
  local now="$1"
  local reason="$2"
  if ! can_restart "${now}"; then
    return 1
  fi
  if [[ "${DRY_RUN}" -eq 1 ]]; then
    log "DRY-RUN: reiniciaría por: ${reason}"
    return 0
  fi
  log "Reiniciando servicios por: ${reason}"
  if [[ "${GLUETUN_OVERLAY:-}" == "1" ]] && compose_cmd ps -q gluetun 2>/dev/null | grep -q .; then
    compose_cmd up -d --force-recreate gluetun engine
  else
    compose_cmd up -d --force-recreate engine
    compose_cmd up -d --force-recreate gateway
  fi
  record_restart "${now}"
}

main() {
  mkdir -p "${STATE_DIR}"
  exec 9>"${LOCK_FILE}"
  if ! flock -n 9; then
    log "Otra instancia en ejecución; salida."
    exit 0
  fi

  if [[ ! -f "${COMPOSE_FILE_BASE}" ]]; then
    log "No existe ${COMPOSE_FILE_BASE}"
    exit 1
  fi

  if compose_cmd ps -q gluetun 2>/dev/null | grep -q .; then
    export GLUETUN_OVERLAY=1
  fi

  local now
  now="$(date +%s)"
  local engine_h gluetun_h gateway_ok=0

  if gateway_ready; then
    gateway_ok=1
  fi
  engine_h="$(container_health engine)"
  gluetun_h="skipped"
  if [[ "${GLUETUN_OVERLAY:-}" == "1" ]]; then
    gluetun_h="$(container_health gluetun)"
  fi

  log "Estado: gateway_ready=${gateway_ok} engine_health=${engine_h} gluetun_health=${gluetun_h}"

  local need_restart=0
  local reason=""

  if [[ "${engine_h}" == "unhealthy" ]] || [[ "${engine_h}" == "missing" ]]; then
    need_restart=1
    reason="motor unhealthy o ausente (engine=${engine_h})"
  fi
  if [[ "${GLUETUN_OVERLAY:-}" == "1" ]] && { [[ "${gluetun_h}" == "unhealthy" ]] || [[ "${gluetun_h}" == "missing" ]]; }; then
    need_restart=1
    reason="gluetun unhealthy o ausente (${gluetun_h}); se recreará gluetun y engine"
  fi
  if [[ "${gateway_ok}" -eq 0 ]] && [[ "${engine_h}" == "healthy" ]]; then
    need_restart=1
    if [[ -z "${reason}" ]]; then
      reason="gateway /health/ready no responde 200 con motor healthy"
    fi
  fi

  if [[ "${need_restart}" -eq 1 ]]; then
    if [[ "${gateway_ok}" -eq 0 ]] && [[ "${engine_h}" == "healthy" ]] && [[ "${gluetun_h}" != "unhealthy" ]] && [[ "${gluetun_h}" != "missing" ]]; then
      if can_restart "${now}"; then
        if [[ "${DRY_RUN}" -eq 1 ]]; then
          log "DRY-RUN: reiniciaría solo gateway por: ${reason}"
        else
          log "Reiniciando gateway por: ${reason}"
          compose_cmd up -d --force-recreate gateway
          record_restart "${now}"
        fi
      fi
    else
      do_restart "${now}" "${reason}"
    fi
  else
    log "Sin acción (no se reinicia por peers P2P ni por fallos de un canal concreto)."
  fi
}

main "$@"