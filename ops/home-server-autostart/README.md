# Arranque automático y redeploy BootLeague en casa

Runbook para que la pila Docker de BootLeague vuelva sola tras reinicio del host y para actualizar un despliegue antiguo **bootlyga** (`6d051b4`) al **BootLeague** actual en `main`.

Relacionado: migración de hardware en `docs/mini-pc-migration.md`, vigilancia opcional en `ops/watchdog/README.md`.

## Linux (mini PC dedicado)

### Capas de reinicio

1. **BIOS / UEFI**: activa **Power On after AC loss**, **Restore on AC Power Loss** o equivalente para que el equipo encienda tras un corte de luz.
2. **Docker Compose**: en `compose.yaml` los servicios `gateway` y `engine` llevan `restart: unless-stopped`. Si el demonio Docker ya corre, los contenedores se levantan solos tras un reinicio del host.
3. **systemd** (recomendado en el mini PC): ordena `docker compose up` cuando arranca el sistema, después de red y Docker.

Ejemplo de unidad: `ops/home-server-autostart/bootleague.service.example`.

```bash
sudo cp ops/home-server-autostart/bootleague.service.example /etc/systemd/system/bootleague.service
# Edita WorkingDirectory y, si aplica, las líneas -f de overlays.
sudo systemctl daemon-reload
sudo systemctl enable --now bootleague.service
sudo systemctl status bootleague.service
```

Comprobación rápida sin mostrar secretos (el script ya viene ejecutable en el repo):

```bash
BOOTLEAGUE_DIR=/opt/bootleague ./ops/home-server-autostart/check-stack.sh
```

Con overlay VPN del motor, añade `USE_GLUETUN=1` (carga `compose.gluetun.example.yaml`; no uses `COMPOSE_FILE_*` del watchdog, es otra convención):

```bash
USE_GLUETUN=1 BOOTLEAGUE_DIR=/opt/bootleague ./ops/home-server-autostart/check-stack.sh
```

El gateway publica en **`127.0.0.1:8080`**. Readiness:

```bash
curl -fsS http://127.0.0.1:8080/health/ready
```

### Proxmox (VM o LXC opcional)

En el nodo Proxmox puedes marcar la VM o el CT con **Start at boot** y orden de arranque posterior al almacenamiento y la red. Dentro del invitado aplica la misma unidad systemd anterior; el hypervisor solo enciende la máquina.

### Nota breve: Intel e1000e y offloading

En algunos mini PC con NIC Intel `e1000e`, TSO/GSO agresivo ha dado cortes raros en streaming largo. Si ves síntomas solo en ese host (no en el resto de la red), prueba desactivar offload en esa interfaz como prueba controlada. No es un requisito de BootLeague; el compose no lo toca.

## Windows (MSI-Jesus, fase transitoria)

Mientras el stack viva en el portátil **MSI-Jesus** con **Docker Desktop** y motor en **WSL2**:

- Activa inicio de Docker Desktop con Windows y deja la pila con `restart: unless-stopped` (igual que en Linux).
- Tras cada reinicio de Windows, confirma que WSL2 y Docker están listos antes de confiar en el acceso remoto.
- **Tailscale** y **`tailscale serve --bg 8080`** en ese equipo siguen siendo el camino HTTPS habitual hacia `127.0.0.1:8080`; no uses Funnel.
- En `.env` con Serve, `BOOTLEAGUE_SECURE_COOKIE=true` (ver `.env.example`).
- Objetivo a medio plazo: mover la pila al mini PC Linux y usar este runbook con systemd.

## Checklist: actualizar de bootlyga (`6d051b4`) a BootLeague (`main`)

Haz copias **antes** de recrear contenedores con el compose nuevo (`name: bootleague`).

### 1. Respaldo del volumen `catalog` y de `.env`

En el despliegue actual de **MSI-Jesus** (`6d051b4`), `compose.yaml` tenía `name: bootlyga`, así que el volumen de datos suele ser **`bootlyga_catalog`**, no `bootleague_catalog`. Tras el upgrade, Compose creará **`bootleague_catalog`**.

Si el contenedor `gateway` existe, el bloque siguiente lee el volumen montado en `/data` para que confirmes o sobrescribas `SOURCE_CATALOG_VOLUME`. Si no defines la variable, se usa el volumen detectado o, si no hay contenedor, **`bootlyga_catalog`**. Confirma también con `docker volume ls`.

`catalog.json` y `auth.db*` salen del **mismo** volumen, con el gateway parado. El subshell evita que un `exit` cierre la shell interactiva.

```bash
BACKUP_DIR="${HOME}/bootleague-backup-$(date -u +%Y%m%d)"
export BACKUP_DIR

(
  set -euo pipefail

  mkdir -p "${BACKUP_DIR}"

  COMPOSE=(docker compose -f compose.yaml -f compose.engine.yaml)
  DETECTED_CATALOG_VOLUME=""
  GATEWAY_ID="$("${COMPOSE[@]}" ps -aq gateway || true)"
  if [ -n "${GATEWAY_ID}" ]; then
    DETECTED_CATALOG_VOLUME="$(
      docker inspect -f '{{range .Mounts}}{{if eq .Destination "/data"}}{{if eq .Type "volume"}}{{.Name}}{{end}}{{end}}{{end}}' "${GATEWAY_ID}"
    )"
    if [ -n "${DETECTED_CATALOG_VOLUME}" ]; then
      echo "El contenedor gateway monta /data desde el volumen: ${DETECTED_CATALOG_VOLUME}"
    else
      echo "Aviso: el contenedor gateway existe, pero /data no es un volumen nombrado."
    fi
  else
    echo "No hay contenedor gateway; se usará el valor por defecto o el que hayas exportado."
  fi

  if [ -z "${SOURCE_CATALOG_VOLUME:-}" ]; then
    SOURCE_CATALOG_VOLUME="${DETECTED_CATALOG_VOLUME:-bootlyga_catalog}"
  elif [ -n "${DETECTED_CATALOG_VOLUME}" ] && [ "${SOURCE_CATALOG_VOLUME}" != "${DETECTED_CATALOG_VOLUME}" ]; then
    echo "Aviso: SOURCE_CATALOG_VOLUME=${SOURCE_CATALOG_VOLUME} no coincide con el montaje ${DETECTED_CATALOG_VOLUME}."
    echo "Si el montaje detectado es el correcto, cancela y exporta SOURCE_CATALOG_VOLUME=${DETECTED_CATALOG_VOLUME}."
  fi
  echo "Volumen de origen: ${SOURCE_CATALOG_VOLUME}"
  echo "Para usar otro volumen, exporta SOURCE_CATALOG_VOLUME antes de repetir este bloque."

  "${COMPOSE[@]}" stop gateway
  restart_gateway() {
    "${COMPOSE[@]}" start gateway || true
  }

  if ! docker volume inspect "${SOURCE_CATALOG_VOLUME}" >/dev/null 2>&1; then
    echo "ERROR: no existe el volumen ${SOURCE_CATALOG_VOLUME}; revisa docker volume ls" >&2
    restart_gateway
    exit 1
  fi

  if ! docker run --rm \
    -v "${SOURCE_CATALOG_VOLUME}:/data:ro" \
    -v "${BACKUP_DIR}:/backup" \
    alpine \
    sh -c 'set -eu
      if [ ! -s /data/catalog.json ]; then
        echo "ERROR: catalog.json no existe o está vacío en el volumen." >&2
        exit 1
      fi
      cp -a /data/catalog.json /backup/catalog.json
      if [ -f /data/auth.db ]; then
        cp -a /data/auth.db /backup/
        if [ -f /data/auth.db-wal ]; then cp -a /data/auth.db-wal /backup/; fi
        if [ -f /data/auth.db-shm ]; then cp -a /data/auth.db-shm /backup/; fi
        chmod 600 /backup/auth.db
        if [ -f /backup/auth.db-wal ]; then chmod 600 /backup/auth.db-wal; fi
        if [ -f /backup/auth.db-shm ]; then chmod 600 /backup/auth.db-shm; fi
        for f in /backup/auth.db /backup/auth.db-wal /backup/auth.db-shm; do
          if [ -f "${f}" ]; then
            mode="$(stat -c "%a" "${f}")"
            if [ "${mode}" != "600" ]; then
              echo "ERROR: ${f} tiene modo ${mode}, se esperaba 600." >&2
              exit 1
            fi
          fi
        done
      else
        echo "No hay auth.db; se omite la copia de Track A."
      fi
    '; then
    echo "ERROR: no se pudo copiar el volumen ${SOURCE_CATALOG_VOLUME}." >&2
    restart_gateway
    exit 1
  fi

  if [ ! -s "${BACKUP_DIR}/catalog.json" ]; then
    echo "ERROR: catalog.json no existe o está vacío en ${BACKUP_DIR}." >&2
    restart_gateway
    exit 1
  fi
  if command -v python3 >/dev/null 2>&1; then
    if ! python3 -c 'import json,sys; json.load(open(sys.argv[1], encoding="utf-8"))' "${BACKUP_DIR}/catalog.json"; then
      echo "ERROR: catalog.json no es JSON válido." >&2
      restart_gateway
      exit 1
    fi
  elif command -v node >/dev/null 2>&1; then
    if ! node -e 'JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))' "${BACKUP_DIR}/catalog.json"; then
      echo "ERROR: catalog.json no es JSON válido." >&2
      restart_gateway
      exit 1
    fi
  else
    echo "ERROR: hace falta python3 o node para validar que catalog.json es JSON." >&2
    restart_gateway
    exit 1
  fi

  if ! cp -a .env "${BACKUP_DIR}/"; then
    echo "ERROR: no se pudo copiar .env a ${BACKUP_DIR}." >&2
    restart_gateway
    exit 1
  fi
  "${COMPOSE[@]}" start gateway
  echo "Respaldo listo en ${BACKUP_DIR}"
)
```

### 2. Renombrar variables en `.env`

| Antes (bootlyga) | Ahora (BootLeague) |
| --- | --- |
| `BOOTLYGA_TOKEN` | `BOOTLEAGUE_TOKEN` |
| `BOOTLYGA_SECURE_COOKIE` (si existía) | `BOOTLEAGUE_SECURE_COOKIE` |
| `BOOTLYGA_CORS_ORIGINS` (si existía) | `BOOTLEAGUE_CORS_ORIGINS` |
| `BOOTLYGA_AUTH_DB` (si existía) | `BOOTLEAGUE_AUTH_DB` (opcional). `compose.yaml` la transmite al gateway; por defecto `/data/auth.db`. La ruta debe estar en almacenamiento persistente (el volumen `catalog` montado en `/data`). |

Otras claves del gateway en compose: `HLS_COOKIE_TTL_SEC`, `ACE_BASE`, `CATALOG_PATH` (no llevan prefijo BOOTLEAGUE en el fichero compose).

### 3. Seguridad tras el rebrand

- **Rota `BOOTLEAGUE_TOKEN`** si la clave antigua se compartió o vivió en capturas.
- Añade o confirma **`BOOTLEAGUE_SECURE_COOKIE=true`** cuando el acceso principal sea HTTPS vía Tailscale Serve.
- Mantén **`chmod 600 .env`** en el host.

### 4. Código y contenedores

```bash
git fetch origin main
git checkout main
git pull --ff-only origin main
docker compose -f compose.yaml -f compose.engine.yaml up -d --build --force-recreate
```

Si usas VPN solo en el motor, añade `-f compose.gluetun.example.yaml` en los mismos comandos (ver `docs/gluetun-nordvpn.md`).

### 5. Restaurar catálogo y auth en el volumen nuevo

Tras el paso 4, el volumen destino es **`bootleague_catalog`** (vacío hasta que restaures). Más contexto en [Migrar de máquina](docs/mini-pc-migration.md#migrar-de-máquina) de `docs/mini-pc-migration.md`.

**Opción A (recomendada si tienes backup del paso 1):** gateway parado, copia al volumen nuevo:

```bash
(
  set -euo pipefail

  DEST_CATALOG_VOLUME=bootleague_catalog
  # BACKUP_DIR igual que en el paso 1 (queda exportada al terminar aquel bloque).
  COMPOSE=(docker compose -f compose.yaml -f compose.engine.yaml)

  if [ -z "${BACKUP_DIR:-}" ]; then
    echo "ERROR: exporta BACKUP_DIR con la ruta del paso 1." >&2
    exit 1
  fi
  if [ ! -s "${BACKUP_DIR}/catalog.json" ]; then
    echo "ERROR: falta catalog.json válido en ${BACKUP_DIR}." >&2
    exit 1
  fi

  "${COMPOSE[@]}" stop gateway
  docker run --rm \
    -v "${DEST_CATALOG_VOLUME}:/data" \
    -v "${BACKUP_DIR}:/backup:ro" \
    alpine \
    sh -c 'set -eu
      test -s /backup/catalog.json
      cp -a /backup/catalog.json /data/catalog.json
      if [ -f /backup/auth.db ]; then
        cp -a /backup/auth.db /data/
        if [ -f /backup/auth.db-wal ]; then cp -a /backup/auth.db-wal /data/; fi
        if [ -f /backup/auth.db-shm ]; then cp -a /backup/auth.db-shm /data/; fi
        chmod 600 /data/auth.db
        if [ -f /data/auth.db-wal ]; then chmod 600 /data/auth.db-wal; fi
        if [ -f /data/auth.db-shm ]; then chmod 600 /data/auth.db-shm; fi
        for f in /data/auth.db /data/auth.db-wal /data/auth.db-shm; do
          if [ -f "${f}" ]; then
            mode="$(stat -c "%a" "${f}")"
            if [ "${mode}" != "600" ]; then
              echo "ERROR: ${f} tiene modo ${mode}, se esperaba 600." >&2
              exit 1
            fi
          fi
        done
      fi
    '
  "${COMPOSE[@]}" up -d
)
```

**Opción B:** importa el catálogo por la API con el stack arriba y **reempareja** cada dispositivo familiar como **`lector`** (códigos de 6 dígitos). No recuperas `auth.db` antiguo en SQLite.

### 6. Verificación

```bash
curl -fsS http://127.0.0.1:8080/health/ready
./ops/home-server-autostart/check-stack.sh
```

Desde fuera, abre la URL HTTPS de Tailscale Serve y comprueba la PWA.

### 7. Dispositivos de la familia

- Si restauraste `auth.db` en el paso 5, los tokens de dispositivo ya emparejados pueden seguir válidos; comprueba login en cada cliente.
- Si usaste la opción B, o un dispositivo falla, vuelve a emparejar con **código de 6 dígitos** (`POST /v1/pairing` desde un admin, `POST /v1/pairing/redeem` en el nuevo dispositivo). Los canjeados reciben rol **`lector`**.
- El token largo del servidor sigue siendo el de administrador principal si lo usas así en la PWA.

### 8. Android TV y releases firmadas

1. **Desinstala una vez** el APK antiguo con `applicationId` **`es.bootlyga.tv`** antes de instalar **`es.bootleague.tv`**.
2. En GitHub Actions, confirma los cuatro secretos de firma OTA (nombres actuales):

| Secret |
| --- |
| `BOOTLEAGUE_KEYSTORE_BASE64` |
| `BOOTLEAGUE_STORE_PASSWORD` |
| `BOOTLEAGUE_KEY_ALIAS` |
| `BOOTLEAGUE_KEY_PASSWORD` |

Detalle en `clients/android-tv/README.md`.

## Orden sugerido en el mini PC nuevo

1. BIOS auto power on.
2. Docker Engine + Compose v2.
3. Clone, `.env`, unidad `bootleague.service`.
4. `tailscale serve` hacia `8080`.
5. Opcional: timer del watchdog (`ops/watchdog/README.md`).
