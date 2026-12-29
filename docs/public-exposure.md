# Preparación para exposición pública (Fase 5)

Esta guía documenta cómo exponer el **listener público** de BootLeague (`PUBLIC_PORT=8081`) detrás de **Caddy** con HTTPS automático mediante **ACME DNS-01**, manteniendo el listener administrativo (`:8080`) y el motor AceStream (`:6878`) 100 % privados.

**Estado del repositorio:** por defecto `compose.yaml` **no** activa `PUBLIC_PORT` ni publica el puerto `8081`. Todos los archivos de esta fase viven en `deploy/public/` como overlays opcionales listos para cuando decidas activar la exposición real.

## Decisiones cerradas fuera de alcance

- **No se implementa Fase 4 (enlaces mágicos por email):** las invitaciones siguen siendo enlaces de un solo uso por `#fragment` entregados manualmente (por ejemplo por WhatsApp). Se evita mantener SMTP, SPF, DKIM y DMARC.
- **No se implementa caché de segmentos HLS en Caddy:** Caddy actúa como proxy transparente con `flush_interval -1`. El fan-out entre espectadores ya lo hace el gateway en memoria y cachear `.m3u8` o `.ts` en disco o RAM complica la revocación inmediata por cuenta (`AbortController` por espectador).

---

## 1. Comparativa de opciones (sin elegir)

El código del gateway es idéntico para ambas opciones. Puedes empezar por una y migrar a la otra sin cambiar la PWA ni la APK (solo cambia la URL del servidor si pasas de `:8443` a `:443`).

| Criterio | Opción A: DIGI Conexión Plus en casa | Opción B: VPS Hetzner CPX02 + Tailscale |
| --- | --- | --- |
| **Topología** | Router DIGI (`8443/tcp`) -> Caddy en Docker en casa -> `gateway:8081` | Internet (`443/tcp`) -> Caddy en VPS -> túnel Tailscale (`8081/tcp`) -> casa |
| **Puerto externo HTTPS** | **`8443`** (los routers DIGI reservan `443`, `80`, `21` y `7547`) | **`443` limpio** (sin puerto en la URL) |
| **Coste recurrente estimado** | +1 EUR/mes (DIGI Conexión Plus) + dominio (~10 EUR/año) | VPS CPX02 UE (~6-7 EUR/mes IVA incl., 20 TB) + dominio (~10 EUR/año) |
| **Puertos abiertos en router de casa** | 1 puerto (`8443/tcp` hacia Caddy) | **0 puertos** en casa |
| **Certificado TLS** | ACME **DNS-01** (obligatorio porque el puerto 80 está reservado) | ACME **DNS-01** (no requiere abrir puerto 80) |
| **IP dinámica / DDNS** | Necesita actualizador **DDNS** para actualizar el registro A del dominio | IPv4 pública fija en el VPS (no requiere DDNS) |
| **Latencia y ancho de banda** | Directo desde casa (sin salto extra ni riesgo de DERP) | Salto extra por el VPS (requiere `direct` por UDP `41641`, evitar DERP) |
| **Compatibilidad en redes restrictivas** | Algunas Wi-Fi de hoteles u oficinas bloquean el puerto `8443` | Funciona prácticamente en cualquier red (`443/tcp`) |
| **Aislamiento de la IP doméstica** | El DNS apunta a la IP pública dinámica de casa | El DNS apunta solo a la IP del VPS |

### Detalle de Opción A (DIGI Conexión Plus + puerto externo `8443`)

- **Por qué `8443`:** los routers entregados por DIGI en España reservan los puertos externos `443`, `80`, `21` y `7547` para gestión del operador. Reenviar `8443/tcp` externo al puerto `8443/tcp` del contenedor `caddy` evita ese bloqueo.
- **URL resultante:** `https://<tu-dominio>:8443` (y `https://<tu-dominio>:8443/tv` para Downloader en Fire TV).
- **ACME DNS-01:** al no tener el puerto `80` disponible, Caddy valida el dominio creando un registro TXT temporal vía API del proveedor DNS (`deploy/public/Dockerfile.caddy` + `deploy/public/Caddyfile.option-a`). Usa un token de API con permiso restringido exclusivamente a la zona DNS de tu dominio. Si usas **DuckDNS** con la versión fijada de Caddy (`2.9.1`), utiliza `CADDY_DNS_MODULE=github.com/caddy-dns/duckdns@v0.4.0` y `CADDY_DNS_PROVIDER=duckdns` (`v0.5.0` exige Go 1.24 / Caddy 2.10), y verifica que el binario compilado incluye el proveedor con `docker run --rm bootleague-caddy-dns caddy list-modules | grep duckdns`.
- **Origen público automático en invitaciones (`PUBLIC_ORIGIN`):** `compose.option-a.yaml` inyecta `PUBLIC_ORIGIN=https://${BOOTLEAGUE_PUBLIC_DOMAIN}:8443` en el gateway para que los enlaces `#invite=` generados desde el panel privado de admin apunten directamente al dominio público sin editarlos a mano.
- **DDNS:** la IP pública de DIGI Conexión Plus es dinámica. Configura un cliente DDNS ligero (por ejemplo `ddclient`, `cloudflare-ddns` o script programado contra la API de tu registrador) que actualice el registro `A` cada 5 minutos.
- **Red interna aislada:** `deploy/public/compose.option-a.yaml` crea una red bridge dedicada `public_edge` (`172.30.0.0/24`) con IP fija para Caddy (`172.30.0.10`) y gateway (`172.30.0.20`), sin publicar el puerto `8081` en el host. Así `TRUSTED_PROXY_IPS=172.30.0.10/32` es exacto y determinista.

### Detalle de Opción B (Hetzner CPX02 + túnel Tailscale + puerto `443` limpio)

- **VPS recomendado:** Hetzner Cloud UE `CPX02` (1 vCPU, 1 GB RAM, 20 TB de tráfico saliente en UE). El VPS solo ejecuta Caddy y Tailscale; **nunca** ejecuta AceStream ni guarda `auth.db` ni el catálogo.
- **URL resultante:** `https://<tu-dominio>` (puerto `443` estándar) y `https://<tu-dominio>/tv` para Downloader.
- **Túnel directo sin DERP:** abre **`41641/udp`** en el firewall de Hetzner y en el firewall local del VPS para que el servidor de casa (aunque esté detrás de CGNAT) negocie WireGuard directo con el VPS. Verifica desde casa con `tailscale ping <vps>` que responde `via <ip-vps>:41641` (`direct`), nunca `via DERP`.
- **Exposición acotada en casa:** `deploy/public/compose.option-b.yaml` publica el listener público **únicamente** en `127.0.0.1:8081:8081` (nunca `0.0.0.0:8081` ni directamente en la IP `100.x.y.z` de Tailscale). Luego se publica en la tailnet con `tailscale serve --bg --tcp 8081 tcp://127.0.0.1:8081` y una ACL de Tailscale que permite `tcp:8081` **exclusivamente** desde `tag:vps`.
- **Frontera de confianza en Docker Desktop (Windows/WSL2):** en Docker Desktop, `gateway` observa la IP de la pasarela interna del host como `socket.remoteAddress`, no `127.0.0.1` ni la IP Tailscale del VPS. Antes de fijar `TRUSTED_PROXY_IPS`, mide la IP exacta que observa el contenedor y ten presente que confiar en esa IP implica confiar también en procesos locales del host que lleguen a `127.0.0.1:8081`.
- **Origen público en invitaciones (`PUBLIC_ORIGIN`):** en Opción B el VPS y el servidor doméstico no comparten `.env.public`; define explícitamente `PUBLIC_ORIGIN=https://<tu-dominio>` en el `.env.public` del servidor doméstico (`compose.option-b.yaml`) para que el panel privado genere enlaces `#invite=` con el dominio público.

---

## 2. Límite de peticiones en el gateway (Caddy no lo trae)

La distribución estándar de Caddy **no incluye rate limiting**. Todo el control de abusos y fuerza bruta se ejecuta dentro del gateway de BootLeague (en memoria acotada a `10.000` claves por limitador, sin expulsar entradas activas):

| Superficie | Variable de entorno | Valor por defecto | Clave | Comportamiento al agotar |
| --- | --- | --- | --- | --- |
| Peticiones sin auth / inválidas en público | `PUBLIC_UNAUTH_RATE_LIMIT` / `PUBLIC_RATE_WINDOW_MS` | `30` / `60 s` | IPv4 o IPv6 `/64` | `429` solo a no autenticados; nunca bloquea a lectores válidos en el mismo NAT |
| API autenticada en público | `PUBLIC_API_RATE_LIMIT` / `PUBLIC_RATE_WINDOW_MS` | `300` / `60 s` | `deviceId` | `429` solo al dispositivo afectado (se borra al revocar) |
| Lecturas HLS en público | `PUBLIC_HLS_RATE_LIMIT` / `PUBLIC_RATE_WINDOW_MS` | `1200` / `60 s` | `deviceId` | `429` solo al dispositivo afectado (se borra al revocar) |
| Canje de invitaciones (por IP) | `INVITE_IP_RATE_LIMIT` / `INVITE_RATE_WINDOW_MS` | `20` / `15 min` | IPv4 o IPv6 `/64` | **Fail-closed:** `429` incluso con invitación válida |
| Canje de invitaciones (por invitación) | `INVITE_TOKEN_RATE_LIMIT` / `INVITE_RATE_WINDOW_MS` | `5` / `15 min` | SHA-256 del token | **Fail-closed:** `429` incluso con invitación válida |
| Inicio Device Flow TV | `DEVICE_FLOW_START_IP_RATE_LIMIT` / `DEVICE_FLOW_RATE_WINDOW_MS` | `10` / `15 min` | IPv4 o IPv6 `/64` | **Fail-closed:** `429` |
| Aprobación Device Flow TV (IP y código) | `DEVICE_FLOW_APPROVE_IP_RATE_LIMIT`, `DEVICE_FLOW_APPROVE_CODE_RATE_LIMIT` | `5` / `15 min` | IP `/64` y SHA-256 código | **Fail-closed:** `429` incluso si acierta el código |
| Polling Device Flow TV | `DEVICE_FLOW_POLL_IP_RATE_LIMIT`, `DEVICE_FLOW_POLL_SECRET_RATE_LIMIT` | `60` y `25` / `60 s` | IP `/64` y SHA-256 `pollSecret` | **Fail-closed:** `429` (más `slow_down` si sondea en < 3 s) |
| Cuotas por cuenta familiar | `MAX_SESSIONS_PER_ACCOUNT`, `MAX_DEVICES_PER_ACCOUNT` | `3` canales, `8` dispositivos | `accountId` | `429 account_session_quota` / `409 account_device_quota` (fan-out en mismo canal permitido) |
| Streams HLS simultáneos (por dispositivo) | `MAX_HLS_STREAMS_PER_DEVICE` | `8` (techo `<= 20`) | `deviceId` | `429 hls_stream_limit` con `Retry-After` |
| Streams HLS simultáneos (global) | `MAX_HLS_STREAMS_GLOBAL` | `50` (techo `<= 100`) | Global gateway | `503 hls_server_busy` con `Retry-After` |

Protección adicional contra conexiones HTTP lentas (slowloris):
- Ambos Caddyfiles fijan `servers { protocols h1 h2; timeouts { read_header 10s; read_body 30s; idle 2m } }` sin `write` global corto para no cortar respuestas HLS largas. HTTP/3 queda desactivado en Caddy 2.9.1 porque `read_body` no cubre HTTP/3 en esa versión.
- Ambos listeners Node del gateway (`admin` y `public`) aplican `headersTimeout = 10 s`, `requestTimeout = 30 s` y timeout de lectura de cuerpo JSON de `30 s` (sin `server.setTimeout()` global, de modo que las respuestas HLS largas no se interrumpen).

Requisitos críticos para que estos límites funcionen detrás de Caddy:
1. Caddy **debe** sobrescribir `X-Forwarded-For` con `{remote_host}` y `X-Forwarded-Host` con `{hostport}` (conservando puertos no estándar como `:8443`, ya configurado en `Caddyfile.option-a` y `Caddyfile.option-b`), evitando que un cliente inyecte IPs falsas o que se pierda el puerto en la comprobación CSRF.
2. El gateway **debe** recibir `TRUSTED_PROXY_IPS` con el `/32` exacto de Caddy (o del salto de red medido). Recuerda que `TRUSTED_PROXY_IPS` exige prefijos mínimos `/8` en IPv4, `/32` en IPv6 y `/104` en IPv4-mapped IPv6, y rechaza `*`, `0/0`, `::/0` y superredes que cubran `::ffff:0:0/96`.

---

## 3. Endurecimiento de red y SSH solo por Tailscale

1. **Sin SSH público:** tanto en un VPS (Opción B) como en un futuro mini-PC Linux en casa, el puerto `22/tcp` **nunca** se abre a Internet.
   - En el firewall del proveedor (Hetzner Cloud Firewall) permite de entrada únicamente `443/tcp` (HTTPS de Caddy) y `41641/udp` (WireGuard directo de Tailscale). Bloquea `22/tcp`, `80/tcp` (no es necesario con DNS-01) y cualquier otro puerto.
   - En el sistema operativo del VPS (`ufw` + `sshd_config`), escucha SSH solo sobre la interfaz `tailscale0` (o usa `tailscale ssh`), con `PermitRootLogin no` y `PasswordAuthentication no`:
     ```bash
     sudo ufw default deny incoming
     sudo ufw default allow outgoing
     sudo ufw allow 443/tcp
     sudo ufw allow 41641/udp
     sudo ufw allow in on tailscale0 to any port 22 proto tcp
     sudo ufw enable
     ```
2. **Administración privada:** el puerto `8080` de BootLeague (`compose.yaml` -> `127.0.0.1:8080:8080`) sigue accesible **únicamente** por tu cuenta de administrador mediante `tailscale serve`. Nunca lo añadas a ningún `Caddyfile`.
3. **ACL de Tailscale para Opción B:** etiqueta el VPS como `tag:vps` y el equipo de casa como `tag:bootleague`, con un único permiso hacia el listener público:
   ```json
   {
     "tagOwners": {
       "tag:bootleague": ["autogroup:admin"],
       "tag:vps": ["autogroup:admin"]
     },
     "grants": [
       {
         "src": ["tag:vps"],
         "dst": ["tag:bootleague"],
         "ip": ["tcp:8081"]
       }
     ]
   }
   ```
   Revisa siempre las reglas previas (`grants` es aditivo) para confirmar que `tag:vps` **no** puede alcanzar `tcp:443` ni `tcp:8080` ni `tcp:22` de tu equipo doméstico.

---

## 4. Guía de despliegue paso a paso

### Despliegue Opción A (DIGI Conexión Plus + puerto `8443` en casa)

1. Activa **DIGI Conexión Plus** y verifica que el router recibe IPv4 pública real (no CGNAT `100.64.0.0/10`).
2. Configura tu registrador DNS con un registro `A` para tu subdominio (por ejemplo `tv.tudominio.tld`) y un actualizador DDNS cada 5 minutos.
3. Genera un token de API DNS con permisos mínimos (solo edición DNS de esa zona) y crea `.env.public` fuera de git partiendo de `deploy/public/.env.public.example`.
4. En el router DIGI, crea una única regla de reenvío de puertos: `TCP 8443` externo -> `TCP 8443` de la IP LAN fija del equipo servidor.
5. Arranca la pila completa con motor AceStream real + overlay de Opción A:
   ```powershell
   docker compose --env-file .env --env-file .env.public `
     -f compose.yaml -f compose.engine.yaml -f deploy/public/compose.option-a.yaml `
     up -d --build
   ```
6. Revisa los logs de `caddy` hasta ver la emisión correcta del certificado ACME DNS-01 y ejecuta las comprobaciones de la sección 5.

### Despliegue Opción B (Hetzner CPX02 + Tailscale + puerto `443` limpio)

La Opción B consta de **dos piezas reproducibles**: el servidor doméstico (overlay `deploy/public/compose.option-b.yaml`) y el VPS Linux con Caddy en red de host (`deploy/public/compose.option-b-vps.yaml`).

1. **Preparar el VPS Linux (`CPX02` en UE):**
   - Aplica el firewall externo de Hetzner (solo `443/tcp` y `41641/udp`), instala Docker Engine + Compose plugin y Tailscale (`sudo tailscale up --advertise-tags=tag:vps`), aplica la ACL de la sección 3 y restringe SSH a `tailscale0`.
   - Apunta el registro `A` (y `AAAA` si activas IPv6) de tu dominio a la IP fija del VPS.
2. **Exponer el listener público en el servidor doméstico (solo loopback + Tailscale):**
   - Mide primero el `socket.remoteAddress` real que ve `gateway` dentro de Docker para fijar `TRUSTED_PROXY_IPS=<ip>/32` en `.env.public`.
   ```powershell
   tailscale serve --bg --tcp 8081 tcp://127.0.0.1:8081
   docker compose --env-file .env --env-file .env.public `
     -f compose.yaml -f compose.engine.yaml -f deploy/public/compose.option-b.yaml `
     up -d --build
   ```
3. **Verificar el túnel directo desde el VPS antes de levantar Caddy:**
   ```bash
   # Debe responder via <ip>:41641 (direct), nunca DERP
   tailscale ping <tailscale-ip-casa>

   # Debe devolver 200 {"status":"live"} a traves de tailscale0
   curl -i "http://<tailscale-ip-casa>:8081/health/live"
   ```
4. **Levantar Caddy en el VPS (`deploy/public/compose.option-b-vps.yaml`):**
   - Copia la carpeta `deploy/public/` al VPS (o clona el repositorio) y crea `.env.public` fuera de git partiendo de `deploy/public/.env.public.example`, fijando `BOOTLEAGUE_ORIGIN_UPSTREAM=http://<tailscale-ip-casa>:8081`.
   - `compose.option-b-vps.yaml` utiliza `network_mode: host` en Linux para que Caddy enlace únicamente `:443` (`auto_https disable_redirects` evita abrir `:80`), conserve `{remote_host}` real sin NAT de Docker, persista certificados en los volúmenes `caddy_data` y `caddy_config`, y alcance `BOOTLEAGUE_ORIGIN_UPSTREAM` directamente a través de la interfaz `tailscale0` del VPS sin publicar puertos adicionales ni modificar la ACL:
   ```bash
   docker compose --env-file .env.public -f deploy/public/compose.option-b-vps.yaml up -d --build
   docker compose -f deploy/public/compose.option-b-vps.yaml ps
   docker compose -f deploy/public/compose.option-b-vps.yaml logs -f caddy
   ```
   - Para detener o reiniciar Caddy en el VPS:
   ```bash
   docker compose -f deploy/public/compose.option-b-vps.yaml down
   ```
5. Ejecuta las comprobaciones post-despliegue de la sección 5 desde una red externa (4G/5G sin Tailscale).

---

## 5. Verificación post-despliegue

Ejecuta estas pruebas desde una red externa (por ejemplo datos móviles 4G/5G sin Tailscale):

```bash
# 1. Salud publica sin sondear AceStream -> debe devolver 200 {"status":"live"}
curl -i "https://<tu-dominio>[:8443]/health/live"

# 2. Superficie admin completamente invisible -> deben devolver 404
curl -i "https://<tu-dominio>[:8443]/health"
curl -i "https://<tu-dominio>[:8443]/health/ready"
curl -i "https://<tu-dominio>[:8443]/v1/accounts"
curl -i "https://<tu-dominio>[:8443]/v1/devices"
curl -i -X POST "https://<tu-dominio>[:8443]/v1/pairing"

# 3. Clave maestra rechazada en el listener publico -> debe devolver 401
curl -i -H "Authorization: Bearer <tu-token-maestro>" "https://<tu-dominio>[:8443]/v1/catalog"

# 4. Atajo de descarga TV -> debe devolver 302 hacia GitHub Releases
curl -I "https://<tu-dominio>[:8443]/tv"
```

---

## 6. Guía de vuelta atrás (rollback inmediato)

Si detectas cualquier anomalía, puedes cortar el acceso público en menos de 1 minuto sin perder el catálogo ni `auth.db` y sin interrumpir tu acceso privado de administrador por Tailscale:

1. **Apagar el listener público en casa:** vuelve a arrancar únicamente los dos ficheros base (`compose.yaml` + `compose.engine.yaml`), sin `deploy/public/compose.option-*.yaml` y sin `PUBLIC_PORT`:
   ```powershell
   docker compose -f compose.yaml -f compose.engine.yaml up -d --remove-orphans
   ```
2. **Cerrar el borde:**
   - En **Opción A:** elimina o desactiva la regla de reenvío `8443/tcp` en el router DIGI.
   - En **Opción B:** ejecuta `tailscale serve --tcp 8081 off` en casa y detén Caddy en el VPS (`docker compose -f deploy/public/compose.option-b-vps.yaml down`).
3. **Si sospechas compromiso de una cuenta o dispositivo:** desde tu listener privado de admin (`https://<tu-equipo>.<tailnet>.ts.net`), abre **Ajustes -> Cuentas e invitaciones** y revoca la cuenta afectada (corta dispositivos, cookies y streams HLS en curso al instante).
4. **Comprobación final:** confirma con `docker compose -f compose.yaml -f compose.engine.yaml ps` que solo aparece `127.0.0.1:8080->8080/tcp` y que `https://<tu-dominio>[:8443]/health/live` deja de responder.

---

## 7. Checklist previa a invitar a la familia

Todas estas comprobaciones son operativas y deben completarse en tu equipo real antes de enviar el primer enlace `#invite=`:

- [ ] **Estabilidad del servidor doméstico (`servidor-domestico` / futuro mini-PC):** desactivar suspensión automática en Windows, configurar acción al cerrar la tapa para no suspender, comprobar inicio automático de Docker Desktop y contenedores con `restart: unless-stopped`, y pasar una prueba continua de 48 a 72 horas.
- [ ] **Motor real activo:** confirmar que el stack arranca con `-f compose.yaml -f compose.engine.yaml` (nunca con `mock-engine`).
- [ ] **Exposición verificada:** pasar las 4 pruebas `curl` de la sección 5 desde 4G/5G y confirmar que no existen otros puertos ni `tailscale funnel` inesperados abiertos.
- [ ] **Tailscale y SSH:** confirmar SSH solo por `tailscale0`, firewall del VPS solo con `443/tcp` y `41641/udp`, y `tailscale ping` en modo `direct` (si usas Opción B).
- [ ] **Copia de seguridad del keystore:** respaldo cifrado fuera del repositorio del `.jks` vigente (`v0.3.3`, `versionCode = 8`) y verificación de los 4 secretos de GitHub Actions.
- [ ] **Pruebas reales extremo a extremo:**
  - Crear cuenta de prueba -> generar enlace `/#invite=...` -> activar manualmente en iPhone desde Safari -> Añadir a pantalla de inicio -> comprobar reproducción HLS y recarga.
  - Abrir APK en Fire TV / Google TV -> obtener código Base32 de 8 caracteres -> aprobar en móvil desde **Ajustes -> Vincular TV** -> comprobar reproducción en la tele.
  - Revocar la cuenta de prueba desde admin -> comprobar que el stream activo se corta en el acto tanto en el móvil como en la tele.
- [ ] **Desactivar ADB en el Fire TV** al terminar las pruebas.
