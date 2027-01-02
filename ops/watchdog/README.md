# Watchdog en el host

Script de ejemplo para un mini PC que ejecuta BootLeague con Docker Compose. Corre **en el host** (cron o systemd timer), no dentro de un contenedor con acceso al socket Docker montado como atajo permanente.

Archivo: `watchdog.example.sh`

## Qué comprueba

| Comprobación | Acción |
| --- | --- |
| `GET /health/ready` en el gateway (por defecto `http://127.0.0.1:8080`), con `Authorization: Bearer` leído de `BOOTLEAGUE_TOKEN` | Si falla y el motor está `healthy`, recrea `gateway` |
| Salud Docker del contenedor `engine` | Si `unhealthy` o ausente, recrea motor (y Gluetun si aplica) |
| Salud Docker de `gluetun` (solo si el servicio existe en el proyecto) | Recrea `gluetun` y `engine` con `--force-recreate` |

**No** reinicia nada porque un canal no tenga peers, falle un directo concreto o la reproducción devuelva error de usuario. Solo infraestructura local.

## Salvaguardas

- **`flock`** en `LOCK_FILE` (por defecto `/var/run/bootleague-watchdog.lock`) evita ejecuciones solapadas.
- **`COOLDOWN_SEC`** (por defecto 300): tiempo mínimo entre reinicios.
- **`MAX_RESTARTS`** (por defecto 3) en **`RESTART_WINDOW_SEC`** (por defecto 3600): al superar el límite deja de reiniciar y escribe una línea de alerta en el log.
- Estado en `STATE_DIR` (por defecto `/var/lib/bootleague-watchdog`).

## Variables de entorno

| Variable | Por defecto | Uso |
| --- | --- | --- |
| `BOOTLEAGUE_DIR` | Auto solo si el script sigue en `ops/watchdog/` dentro del clone | **Obligatorio** si copias el script a `/usr/local/bin` |
| `COMPOSE_FILE_*` | `compose.yaml`, `compose.engine.yaml`, `compose.gluetun.example.yaml` | Rutas a overlays bajo `BOOTLEAGUE_DIR` |
| `GLUETUN_OVERLAY` | `1`/`0` o detección (`ps -a gluetun`, etiquetas del contenedor `engine`) | Con overlay activo, los reinicios del motor siempre incluyen `compose.gluetun.example.yaml` |
| `GATEWAY_READY_URL` | `http://127.0.0.1:8080/health/ready` | URL de readiness |
| `BOOTLEAGUE_TOKEN` | (obligatorio) | Clave del host para `Authorization: Bearer`. Si falta, el script sale con error y no imprime el valor |
| `LOG_FILE` | `/var/log/bootleague-watchdog.log` | Log append (si el directorio es escribible) |

El script usa `compose.engine.yaml` si el fichero existe. Para omitir el motor real, renómbralo temporalmente o define rutas vacías no válidas: mejor ajusta `COMPOSE_FILE_ENGINE` a un path inexistente y exporta solo los ficheros que quieras (edita una copia local del script).

## Instalación

```bash
chmod 750 ops/watchdog/watchdog.example.sh
sudo cp ops/watchdog/watchdog.example.sh /usr/local/bin/bootleague-watchdog.sh
```

Cron (cada 5 minutos; ajusta la ruta del clone):

```cron
*/5 * * * * root BOOTLEAGUE_DIR=/opt/bootleague GLUETUN_OVERLAY=1 /usr/local/bin/bootleague-watchdog.sh >> /var/log/bootleague-watchdog.log 2>&1
```

Sin VPN Gluetun, omite `GLUETUN_OVERLAY=1` (la detección suele bastar si ya levantaste el overlay alguna vez).

Ejemplo de **systemd** (`bootleague-watchdog.service`):

```ini
[Service]
Type=oneshot
Environment=BOOTLEAGUE_DIR=/opt/bootleague
Environment=GLUETUN_OVERLAY=1
ExecStart=/usr/local/bin/bootleague-watchdog.sh
```

Timer `OnUnitActiveSec=5min` en una unidad `bootleague-watchdog.timer` aparte.

## Modo dry-run

```bash
./ops/watchdog/watchdog.example.sh --dry-run
```

No llama a `docker compose up`. Sirve para ver qué habría hecho y comprobar rutas de compose en el host.

## Inspección de logs

```bash
tail -n 50 /var/log/bootleague-watchdog.log
grep ALERTA /var/log/bootleague-watchdog.log
```

Cada línea lleva marca UTC. Si ves el mensaje de límite de reinicios, investiga `docker compose logs engine gateway gluetun` antes de borrar el estado en `STATE_DIR`.

## Validación de sintaxis

```bash
bash -n ops/watchdog/watchdog.example.sh
```

## Relación con Gluetun

Si el overlay `compose.gluetun.example.yaml` está activo, un reinicio por fallo de VPN recrea **`gluetun` y `engine`** juntos, igual que en `docs/gluetun-nordvpn.md`. El gateway no comparte netns con Gluetun y solo se recrea cuando `/health/ready` falla con el motor sano.