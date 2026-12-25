# Gluetun y NordVPN (opcional)

BootLeague funciona sin VPN: `compose.yaml` conecta el gateway al motor por la red Docker `bootleague`. Este overlay es para quien quiera que **solo el tráfico del motor Acestream** salga por NordVPN, manteniendo el gateway en la red local (Tailscale Serve, `127.0.0.1:8080`, etc.).

## Cuándo usarlo

- Mini PC o NAS en casa donde el proveedor o la política de red obligan a tunelizar el P2P del motor.
- No sustituye a Tailscale para acceso remoto: sigue siendo la forma prevista de entrar al gateway sin abrir puertos en el router.

## Modo pasivo (sin reenvío de puertos)

NordVPN en plan estándar o IP dedicada **no ofrece reenvío de puertos** hacia tu casa. El motor trabaja en modo pasivo: se conecta al swarm P2P saliendo por la IP de la VPN. No esperes abrir el puerto 6878 en Internet ni anunciar un endpoint público.

Las credenciales WireGuard de NordVPN son **credenciales de servicio** (no el email de la cuenta). Genéralas en el panel de NordVPN y guarda la clave privada solo en `.env`:

```env
WIREGUARD_PRIVATE_KEY=tu_clave_privada_wireguard
```

```bash
chmod 600 .env
```

Nunca subas `.env` al repositorio.

## Qué hace el overlay

Archivo: `compose.gluetun.example.yaml`.

1. **`gluetun`** (`qmcgaw/gluetun`) se une a `bootleague`, con `NET_ADMIN` y `/dev/net/tun`.
2. **`engine`** usa `network_mode: "service:gluetun"`: comparte la pila de red del contenedor VPN. Deja de tener IP propia en `bootleague`; el gateway lo alcanza como `http://gluetun:6878` (puerto escuchado dentro del netns compartido).
3. **Kill-switch**: `FIREWALL=on` (valor por defecto de Gluetun). Si la VPN cae, el tráfico del motor no debe salir por la interfaz doméstica.
4. **DNS**: `DNS_UPSTREAM_RESOLVER_TYPE=dot` (DNS sobre TLS, valor por defecto de Gluetun) y `DNS_UPSTREAM_IPV6=off` para no resolver AAAA por el resolvedor interno.
5. **`FIREWALL_INPUT_PORTS=6878`**: permite que otros contenedores en `bootleague` (el gateway) conecten al API HTTP del motor en el namespace de Gluetun.
6. **Sin `FIREWALL_OUTBOUND_SUBNETS`**: no se abre atajo a la LAN. El egress del motor queda acotado al túnel VPN (salvo lo que Gluetun permita por defecto para su propio funcionamiento).

No se publica el puerto `6878` en el host: el motor sigue siendo interno a Docker.

Con motor real, `cap_drop: [ALL]` y `security_opt: [no-new-privileges:true]` vienen de `compose.engine.yaml` (no se repiten en este overlay: Compose concatena listas y falla al fusionar). En Linux las capabilities son por proceso; el contenedor `engine` sigue sin privilegios aunque comparta red con `gluetun`.

## Arranque

Con motor simulado (CI o pruebas locales con clave ficticia):

```bash
docker compose -f compose.yaml -f compose.gluetun.example.yaml up -d --build
```

Con motor real:

```bash
docker compose -f compose.yaml -f compose.engine.yaml -f compose.gluetun.example.yaml up -d --build
```

Requiere **Docker Compose v2.24+** por `depends_on.gluetun.restart: true`: si Gluetun se recrea y vuelve a healthy, Compose reinicia el motor para volver a enlazar el `network_mode: service:gluetun`.

## Recrear Gluetun sin dejar el motor huérfano

Al recrear solo `gluetun`, el motor puede quedar apuntando a un netns antiguo. Usa:

```bash
docker compose -f compose.yaml -f compose.engine.yaml -f compose.gluetun.example.yaml up -d --force-recreate gluetun engine
```

(o incluye el mismo conjunto de ficheros que uses en el día a día, con o sin `compose.engine.yaml`).

`depends_on` con `restart: true` ayuda tras un reinicio ordenado de Gluetun, pero un `--force-recreate` manual de ambos servicios evita estados rotos.

## Comprobaciones en vivo

Sustituye `TU_IP_CASA` por la IP pública de tu conexión doméstica (sin VPN).

**1. IP pública del túnel distinta a la de casa**

```bash
curl -sS https://ifconfig.me/ip
# anota TU_IP_CASA

docker compose -f compose.yaml -f compose.engine.yaml -f compose.gluetun.example.yaml exec gluetun wget -qO- https://ifconfig.me/ip
# debe ser distinta a TU_IP_CASA cuando la VPN está arriba
```

**2. Gateway alcanza el motor**

```bash
docker compose -f compose.yaml -f compose.engine.yaml -f compose.gluetun.example.yaml exec gateway \
  node -e "fetch('http://gluetun:6878/webui/api/service?method=get_version').then(r=>r.text()).then(t=>console.log(t.slice(0,120))).catch(e=>{console.error(e);process.exit(1)})"
```

**3. Kill-switch (solo si puedes permitirte una prueba breve)**

Para el contenedor VPN o desconecta NordVPN en el panel y comprueba que el motor deja de tener egress útil (reproducción fallida, timeouts). Vuelve a levantar la pila en cuanto termines. No interpretes un canal sin peers como fallo de VPN.

## MTU (solo si hay fragmentación)

Si ves cortes o conexiones que no arrancan tras minutos estables, prueba a bajar el MTU WireGuard con la variable `WIREGUARD_MTU` en el servicio `gluetun` (por ejemplo valores entre 1280 y 1420). Gluetun usa `0` por defecto (PMTUD). **No** fijamos un valor por defecto en el ejemplo: depende del proveedor y de la ruta.

## Monitorización en el host

El script de ejemplo `ops/watchdog/watchdog.example.sh` puede reiniciar `gluetun` y `engine` juntos si el overlay está activo. Ver `ops/watchdog/README.md`.