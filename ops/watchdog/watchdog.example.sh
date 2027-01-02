#!/usr/bin/env bash
# Vigilancia en el HOST (cron/systemd). No montes /var/run/docker.sock en un contenedor para esto.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

DRY_RUN=0
if [[ "${1:-}" == "--dry-run" ]]; then
  DRY_RUN=1
fi

resolve_bootleague_dir() {
  if [[ -n "${BOOTLEAGUE_DIR:-}" ]]; then
    if [[ ! -f "${BOOTLEAGUE_DIR}/compose.yaml" ]]; then
      echo "BOOTLEAGUE_DIR=${BOOTLEAGUE_DIR} no contiene compose.yaml" >&2
      exit 1
    fi
    printf '%s' "${BOOTLEAGUE_DIR}"
    return
  fi
  local candidate
  candidate="$(cd "${SCRIPT_DIR}/../.." && pwd)"
  if [[ -f "${candidate}/compose.yaml" ]]; then
    printf '%s' "${candidate}"
    return
  fi
  echo "No se encontró compose.yaml. Si copiaste el script fuera del repo, define BOOTLEAGUE_DIR (ruta al clon de BootLeague)." >&2
  exit 1
}

BOOTLEAGUE_DIR="$(resolve_bootleague_dir)"
COMPOSE_FILE_BASE="${COMPOSE_FILE_BASE:-${BOOTLEAGUE_DIR}/compose.yaml}"
COMPOSE_FILE_ENGINE="${COMPOSE_FILE_ENGINE:-${BOOTLEAGUE_DIR}/compose.engine.yaml}"
COMPOSE_FILE_GLUETUN="${COMPOSE_FILE_GLUETUN:-${BOOTLEAGUE_DIR}/compose.gluetun.example.yaml}"
GATEWAY_READY_URL="${GATEWAY_READY_URL:-http://127.0.0.1:8080/health/ready}"
LOCK_FILE="${LOCK_FILE:-/var/run/bootleague-watchdog.lock}"
LOG_FILE="${LOG_FILE:-/var/log/bootleague-watchdog.log}"
COOLDOWN_SEC="${COOLDOWN_SEC:-300}"
MAX_RESTARTS="${MAX_RESTARTS:-3}"
RESTART_WINDOW_SEC="${RESTART_WINDOW_SEC:-3600}"
STATE_DIR="${STATE_DIR:-/var/lib/bootleague-watchdog}"
LAST_RESTART_FILE="${STATE_DIR}/last_restart_epoch"
RESTART_COUNT_FILE="${STATE_DIR}/restart_count"
WINDOW_START_FILE="${STATE_DIR}/window_start_epoch"

GLUETUN_OVERLAY_ACTIVE=0

log() {
  local line
  line="[$(date -u +%Y-%m-%dT%H:%M:%SZ)] $*"
  echo "${line}"
  if [[ -w "$(dirname "${LOG_FILE}")" ]] 2>/dev/null; then
    echo "${line}" >>"${LOG_FILE}"
  fi
}

compose_files_build() {
  local -n _out=$1
  local include_gluetun="${2:-${GLUETUN_OVERLAY_ACTIVE}}"
  _out=(-f "${COMPOSE_FILE_BASE}")
  if [[ -f "${COMPOSE_FILE_ENGINE}" ]]; then
    _out+=(-f "${COMPOSE_FILE_ENGINE}")
  fi
  if [[ "${include_gluetun}" -eq 1 ]] && [[ -f "${COMPOSE_FILE_GLUETUN}" ]]; then
    _out+=(-f "${COMPOSE_FILE_GLUETUN}")
  fi
}

compose_cmd() {
  local -a files=()
  compose_files_build files
  docker compose "${files[@]}" "$@"
}

compose_cmd_with_gluetun() {
  local -a files=()
  compose_files_build files 1
  docker compose "${files[@]}" "$@"
}

engine_uses_gluetun_overlay() {
  local engine_cid config_files network_mode
  engine_cid="$(compose_cmd_with_gluetun ps -a -q engine 2>/dev/null | head -n1 || true)"
  if [[ -z "${engine_cid}" ]]; then
    return 1
  fi
  config_files="$(docker inspect --format '{{index .Config.Labels "com.docker.compose.project.config_files"}}' "${engine_cid}" 2>/dev/null || true)"
  if [[ "${config_files}" == *"gluetun"* ]]; then
    return 0
  fi
  network_mode="$(docker inspect --format '{{.HostConfig.NetworkMode}}' "${engine_cid}" 2>/dev/null || true)"
  [[ "${network_mode}" == *"gluetun"* ]]
}

init_gluetun_overlay() {
  if [[ "${GLUETUN_OVERLAY:-}" == "0" ]]; then
    GLUETUN_OVERLAY_ACTIVE=0
    return
  fi
  if [[ "${GLUETUN_OVERLAY:-}" == "1" ]]; then
    GLUETUN_OVERLAY_ACTIVE=1
    return
  fi
  if [[ ! -f "${COMPOSE_FILE_GLUETUN}" ]]; then
    GLUETUN_OVERLAY_ACTIVE=0
    return
  fi
  if grep -q . < <(compose_cmd_with_gluetun ps -a -q gluetun 2>/dev/null); then
    GLUETUN_OVERLAY_ACTIVE=1
    return
  fi
  if engine_uses_gluetun_overlay; then
    GLUETUN_OVERLAY_ACTIVE=1
    return
  fi
  GLUETUN_OVERLAY_ACTIVE=0
}

container_health() {
  local service="$1"
  local cid
  cid="$(compose_cmd ps -a -q "${service}" 2>/dev/null | head -n1 || true)"
  if [[ -z "${cid}" ]]; then
    echo "missing"
    return
  fi
  docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "${cid}" 2>/dev/null || echo "unknown"
}

require_bootleague_token() {
  if [[ -z "${BOOTLEAGUE_TOKEN:-}" ]]; then
    echo "ERROR: falta BOOTLEAGUE_TOKEN en el entorno del host. /health/ready exige Authorization: Bearer." >&2
    exit 1
  fi
}

gateway_ready() {
  local code
  code="$(curl -fsS -o /dev/null -w '%{http_code}' --connect-timeout 5 --max-time 15 \
    -H "Authorization: Bearer ${BOOTLEAGUE_TOKEN}" \
    "${GATEWAY_READY_URL}" 2>/dev/null || echo "000")"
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
    return 0
  fi
  if [[ "${DRY_RUN}" -eq 1 ]]; then
    if [[ "${GLUETUN_OVERLAY_ACTIVE}" -eq 1 ]]; then
      log "DRY-RUN: reiniciaría gluetun y engine por: ${reason}"
    else
      log "DRY-RUN: reiniciaría engine y gateway por: ${reason}"
    fi
    return 0
  fi
  log "Reiniciando servicios por: ${reason}"
  if [[ "${GLUETUN_OVERLAY_ACTIVE}" -eq 1 ]]; then
    compose_cmd up -d --force-recreate gluetun engine
  else
    compose_cmd up -d --force-recreate engine
    compose_cmd up -d --force-recreate gateway
  fi
  record_restart "${now}"
}

main() {
  require_bootleague_token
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

  init_gluetun_overlay

  local now
  now="$(date +%s)"
  local engine_h gluetun_h gateway_ok=0

  if gateway_ready; then
    gateway_ok=1
  fi
  engine_h="$(container_health engine)"
  gluetun_h="skipped"
  if [[ "${GLUETUN_OVERLAY_ACTIVE}" -eq 1 ]]; then
    gluetun_h="$(container_health gluetun)"
  fi

  log "Estado: gateway_ready=${gateway_ok} engine_health=${engine_h} gluetun_health=${gluetun_h} gluetun_overlay=${GLUETUN_OVERLAY_ACTIVE}"

  local need_restart=0
  local reason=""

  if [[ "${engine_h}" == "unhealthy" ]] || [[ "${engine_h}" == "missing" ]]; then
    need_restart=1
    reason="motor unhealthy o ausente (engine=${engine_h})"
  fi
  if [[ "${GLUETUN_OVERLAY_ACTIVE}" -eq 1 ]] && { [[ "${gluetun_h}" == "unhealthy" ]] || [[ "${gluetun_h}" == "missing" ]]; }; then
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
    if [[ "${gateway_ok}" -eq 0 ]] && [[ "${engine_h}" == "healthy" ]] \
      && [[ "${GLUETUN_OVERLAY_ACTIVE}" -eq 0 || ( "${gluetun_h}" != "unhealthy" && "${gluetun_h}" != "missing" ) ]]; then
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