#!/usr/bin/env bash
# Comprueba que la pila Compose está arriba y que el gateway responde en readiness.
# No lee ni imprime .env ni secretos. Exige BOOTLEAGUE_TOKEN en el entorno del host.
# Overlay Gluetun opcional: USE_GLUETUN=1 (añade compose.gluetun.example.yaml).
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BOOTLEAGUE_DIR="${BOOTLEAGUE_DIR:-$(cd "${SCRIPT_DIR}/../.." && pwd)}"
GATEWAY_READY_URL="${GATEWAY_READY_URL:-http://127.0.0.1:8080/health/ready}"
COMPOSE_FILES=(-f compose.yaml -f compose.engine.yaml)
REQUIRED_SERVICES=(gateway engine)

if [[ "${USE_GLUETUN:-}" == "1" ]]; then
  if [[ ! -f "${BOOTLEAGUE_DIR}/compose.gluetun.example.yaml" ]]; then
    echo "ERROR: USE_GLUETUN=1 pero falta compose.gluetun.example.yaml" >&2
    exit 1
  fi
  COMPOSE_FILES+=(-f compose.gluetun.example.yaml)
  REQUIRED_SERVICES=(gluetun engine gateway)
fi

cd "${BOOTLEAGUE_DIR}"

if [[ -z "${BOOTLEAGUE_TOKEN:-}" ]]; then
  echo "ERROR: falta BOOTLEAGUE_TOKEN en el entorno del host. /health/ready exige Authorization: Bearer." >&2
  exit 1
fi

if ! command -v docker >/dev/null 2>&1; then
  echo "ERROR: docker no está en PATH" >&2
  exit 1
fi

docker compose "${COMPOSE_FILES[@]}" ps

if ! running_output="$(docker compose "${COMPOSE_FILES[@]}" ps --status running --services)"; then
  echo "ERROR: docker compose ps --status running falló" >&2
  exit 1
fi
running_services=()
if [[ -n "${running_output}" ]]; then
  mapfile -t running_services <<< "${running_output}"
fi
for svc in "${REQUIRED_SERVICES[@]}"; do
  found=0
  for running in "${running_services[@]}"; do
    if [[ "${running}" == "${svc}" ]]; then
      found=1
      break
    fi
  done
  if [[ "${found}" -eq 0 ]]; then
    echo "ERROR: el servicio ${svc} no está en estado running" >&2
    exit 1
  fi
done

http_code="$(curl -fsS -o /dev/null -w '%{http_code}' \
  -H "Authorization: Bearer ${BOOTLEAGUE_TOKEN}" \
  "${GATEWAY_READY_URL}" || true)"
if [[ "${http_code}" != "200" ]]; then
  echo "ERROR: ${GATEWAY_READY_URL} respondió HTTP ${http_code:-sin conexión} (se esperaba 200)" >&2
  exit 1
fi

echo "OK: servicios requeridos en running y ${GATEWAY_READY_URL} responde 200"