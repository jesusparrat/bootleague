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

Comprobación rápida sin mostrar secretos:

```bash
chmod 755 ops/home-server-autostart/check-stack.sh
BOOTLEAGUE_DIR=/opt/bootleague ./ops/home-server-autostart/check-stack.sh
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

Haz copias **antes** de recrear contenedores.

### 1. Respaldo del volumen `catalog` y de `.env`

Nombre habitual del volumen: `bootleague_catalog` (proyecto Compose `bootleague`). Confirma con `docker volume ls | grep catalog`.

```bash
mkdir -p ~/bootleague-backup-$(date -u +%Y%m%d)
docker compose -f compose.yaml -f compose.engine.yaml exec gateway cat /data/catalog.json \
  > ~/bootleague-backup-$(date -u +%Y%m%d)/catalog.json
cp -a .env ~/bootleague-backup-$(date -u +%Y%m%d)/
```

Si usas emparejamiento de dispositivos (Track A), incluye `auth.db` y sidecars WAL si existen:

```bash
docker compose -f compose.yaml -f compose.engine.yaml stop gateway
docker run --rm -v bootleague_catalog:/data -v "$PWD/backup-auth:/backup" alpine \
  sh -c 'cp -a /data/auth.db* /backup/ 2>/dev/null; ls -la /backup'
docker compose -f compose.yaml -f compose.engine.yaml start gateway
```

(Ajusta el nombre del volumen si difiere.)

### 2. Renombrar variables en `.env`

| Antes (bootlyga) | Ahora (BootLeague) |
| --- | --- |
| `BOOTLYGA_TOKEN` | `BOOTLEAGUE_TOKEN` |
| `BOOTLYGA_SECURE_COOKIE` (si existía) | `BOOTLEAGUE_SECURE_COOKIE` |
| `BOOTLYGA_CORS_ORIGINS` (si existía) | `BOOTLEAGUE_CORS_ORIGINS` |
| `BOOTLYGA_AUTH_DB` (si existía) | `BOOTLEAGUE_AUTH_DB` (opcional: por defecto `auth.db` junto a `CATALOG_PATH`, en compose `/data/auth.db`) |

Otras claves del gateway en compose: `HLS_COOKIE_TTL_SEC`, `ACE_BASE`, `CATALOG_PATH` (no llevan prefijo BOOTLEAGUE en el fichero compose).

### 3. Seguridad tras el rebrand

- **Rota `BOOTLEAGUE_TOKEN`** si la clave antigua se compartió o vivió en capturas.
- Añade o confirma **`BOOTLEAGUE_SECURE_COOKIE=true`** cuando el acceso principal sea HTTPS vía Tailscale Serve.
- Mantén **`chmod 600 .env`** en el host.

### 4. Código y contenedores

```bash
git fetch origin main
git checkout main   # o la revisión deseada
docker compose -f compose.yaml -f compose.engine.yaml up -d --build --force-recreate
```

Si usas VPN solo en el motor, añade `-f compose.gluetun.example.yaml` en los mismos comandos (ver `docs/gluetun-nordvpn.md`).

### 5. Verificación

```bash
curl -fsS http://127.0.0.1:8080/health/ready
./ops/home-server-autostart/check-stack.sh
```

Desde fuera, abre la URL HTTPS de Tailscale Serve y comprueba la PWA.

### 6. Dispositivos de la familia

- Vuelve a emparejar móviles, portátiles y TV con **código de 6 dígitos** (`POST /v1/pairing` desde un admin, `POST /v1/pairing/redeem` en el nuevo dispositivo). Los dispositivos canjeados reciben rol **`lector`** (lectura y reproducción; sin gestión de catálogo).
- El token largo del servidor sigue siendo el de administrador principal si lo usas así en la PWA.

### 7. Android TV y releases firmadas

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