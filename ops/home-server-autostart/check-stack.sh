#!/usr/bin/env bash
# Comprueba que la pila Compose está arriba y que el gateway responde en readiness.
# No lee ni imprime .env ni secretos.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BOOTLEAGUE_DIR="${BOOTLEAGUE_DIR:-$(cd "${SCRIPT_DIR}/../.." && pwd)}"
GATEWAY_READY_URL="${GATEWAY_READY_URL:-http://127.0.0.1:8080/health/ready}"
COMPOSE_FILES=(-f compose.yaml -f compose.engine.yaml)

if [[ -n "${COMPOSE_FILE_GLUETUN:-}" && -f "${BOOTLEAGUE_DIR}/compose.gluetun.example.yaml" ]]; then
  COMPOSE_FILES+=(-f compose.gluetun.example.yaml)
fi

cd "${BOOTLEAGUE_DIR}"

if ! command -v docker >/dev/null 2>&1; then
  echo "ERROR: docker no está en PATH" >&2
  exit 1
fi

docker compose "${COMPOSE_FILES[@]}" ps

http_code="$(curl -fsS -o /dev/null -w '%{http_code}' "${GATEWAY_READY_URL}" || true)"
if [[ "${http_code}" != "200" ]]; then
  echo "ERROR: ${GATEWAY_READY_URL} respondió HTTP ${http_code:-sin conexión} (se esperaba 200)" >&2
  exit 1
fi

echo "OK: contenedores listados y ${GATEWAY_READY_URL} responde 200"