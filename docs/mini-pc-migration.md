# Migración a un mini PC dedicado

Guía para mover BootLeague de un portátil o VM a un **mini PC x86-64** que quede encendido en casa. No sustituye al README del repo; recoge decisiones de despliegue largo plazo. Para **arranque automático con systemd** y el checklist de redeploy tras el rebrand, mira `ops/home-server-autostart/README.md`.

## Checklist de hardware y SO

| Tema | Recomendación |
| --- | --- |
| CPU | x86-64 (`linux/amd64`). La imagen del motor real no publica ARM. |
| BIOS / UEFI | Tras corte de luz: **Power On** o equivalente, para que el equipo arranque solo. |
| Red | Ethernet cableada al router (menos jitter que Wi‑Fi para horas de directo). |
| SO | Debian o Ubuntu LTS, usuario sin sudo diario si puedes, SSH por clave. |
| Parches | `unattended-upgrades` para seguridad del host. |
| Docker | Engine y plugin Compose v2 (v2.24+ si usarás Gluetun con `depends_on.restart`). |

### Rotación de logs del demonio Docker

Evita llenar el disco con logs de contenedores. En el host, `/etc/docker/daemon.json` (reinicia Docker tras cambiarlo):

```json
{
  "log-driver": "json-file",
  "log-opts": {
    "max-size": "10m",
    "max-file": "3"
  }
}
```

Los servicios del compose pueden repetir `logging` (como en `compose.gluetun.example.yaml`); la política del demonio cubre lo que no la defina.

## Primer arranque y variables

1. Clona el repo, copia `.env.example` a `.env`, genera un `BOOTLEAGUE_TOKEN` largo.
2. **`chmod 600 .env`** en el host.
3. Con **Tailscale Serve** (u otro terminador HTTPS delante de `127.0.0.1:8080`), define:

   ```env
   BOOTLEAGUE_SECURE_COOKIE=true
   ```

4. Arranque con motor real:

   ```bash
   docker compose -f compose.yaml -f compose.engine.yaml up -d --build
   ```

5. **Primer arranque con `cap_drop: ALL`**: `compose.engine.yaml` deja el motor sin capabilities Linux. Si el contenedor `engine` entra en bucle de reinicio o el healthcheck no pasa en el `start_period`, revisa logs (`docker compose logs engine`). Rollback temporal: quita el overlay del motor y usa solo `compose.yaml` (simulador) hasta diagnosticar, o comenta `cap_drop` en una rama local **sin subir secretos** (en producción conviene arreglar la imagen o permisos antes de relajar seguridad).

6. Comprueba **Tailscale Serve** hacia el puerto local del gateway (según tu `tailscale serve` / Funnel desactivado, como indica el proyecto).

7. Gateway en local, en el listener admin (`127.0.0.1:8080`): `/health/live` es abierto y debe devolver 200; `/health` y `/health/ready` exigen sesión (`Authorization: Bearer` o cookie). Ejemplos:

   ```bash
   curl -fsS http://127.0.0.1:8080/health/live
   curl -fsS -H "Authorization: Bearer ${BOOTLEAGUE_TOKEN}" http://127.0.0.1:8080/health
   curl -fsS -H "Authorization: Bearer ${BOOTLEAGUE_TOKEN}" http://127.0.0.1:8080/health/ready
   ```

## Firewall del host y puertos Docker

Docker publica puertos **por delante de UFW/iptables del host**. Con la compose por defecto el gateway escucha en **`127.0.0.1:8080`**: solo procesos en el mini PC (y lo que enrutes, p. ej. Tailscale) llegan ahí.

Si usas `compose.lan.yaml`, el gateway pasa a **`0.0.0.0:8080`**: cualquier dispositivo en la LAN puede intentar conectar. Ajusta reglas del router y confía en `BOOTLEAGUE_TOKEN` y en el auth de dispositivos (Track A: SQLite en el volumen `catalog`).

Documentación de referencia: [Packet filtering and firewalls](https://docs.docker.com/engine/network/packet-filtering-firewalls/).

El motor **no** publica 6878 al host en la compose estándar (ni con el overlay Gluetun).

## Copias de seguridad y restauración

Datos importantes:

| Dato | Ubicación |
| --- | --- |
| Catálogo de canales | Volumen Docker `catalog` → `/data/catalog.json` y `catalog.json.bak` |
| Secretos y flags | `.env` en el host (fuera del volumen) |
| Auth de dispositivos (Track A) | `/data/auth.db` y sidecars WAL `auth.db-wal`, `auth.db-shm` en el mismo volumen |

### Catálogo

```bash
docker compose -f compose.yaml -f compose.engine.yaml exec gateway cat /data/catalog.json > catalog.json.backup
```

Restaura con el gateway parado o con cuidado de no pisar en caliente; el gateway escribe de forma atómica con `.bak`.

### Auth SQLite

**No** muevas `auth.db` / WAL a un bind mount en Windows o en una carpeta de red: SQLite sobre SMB/NFS y permisos raros corrompen WAL.

Opciones seguras:

1. **API `backup()` de Node 22** (gateway en Node 22.24+): script puntual o endpoint interno que copie a un fichero en el host mientras el servicio corre (WAL consistente).
2. **Copia en frío**: para el gateway, copia los tres ficheros si existen:

   ```bash
   docker compose -f compose.yaml -f compose.engine.yaml stop gateway
   docker run --rm -v bootleague_catalog:/data -v "$PWD/backup:/backup" alpine \
     sh -c 'cp -a /data/auth.db* /backup/ 2>/dev/null; ls -la /backup'
   docker compose -f compose.yaml -f compose.engine.yaml start gateway
   ```

   Ajusta el nombre del volumen (`docker volume ls | grep catalog`).

### Migrar de máquina

1. Exporta `catalog.json`, `.env` y backup de `auth.db*`.
2. En el mini PC, crea `.env`, levanta la pila, detén gateway si vas a restaurar auth en frío.
3. Importa catálogo por la API o sustituye `catalog.json` en el volumen con el servicio parado.
4. Verifica `/health/live` (abierto), `/health/ready` con `Authorization: Bearer` y un login de dispositivo.

## VPN opcional del motor

Si necesitas NordVPN solo para el motor, mira `docs/gluetun-nordvpn.md` y `compose.gluetun.example.yaml`. El gateway no va dentro del túnel.

## Otros servicios en el mismo mini PC (opcional)

Sin otro servidor físico puedes convivir en el mismo host:

- **Home Assistant** (contenedor o instalación supervisada en otra VM ligera).
- **Widgets CRTM Madrid** (página estática o contenedor nginx con HTML que ya uses).
- **Panel Kindle** o dashboard de bajo consumo apuntando a URLs internas o a Tailscale.

Separa volúmenes y backups por servicio. BootLeague solo necesita Docker, el volumen `catalog`, `.env` y (si aplica) `engine-state` del motor.

## Vigilancia en el host

Cron o systemd timer con `ops/watchdog/watchdog.example.sh`: revisa salud del gateway y del contenedor del motor, no reinicia por falta de peers. Ver `ops/watchdog/README.md`.