# BootLeague

Reproductor de deportes en directo para casa. El motor Acestream vive en un contenedor. El gateway es el único origen que ven el navegador, el móvil, el televisor y, más adelante, el escritorio. La lista de canales la pone quien usa el aparato.

No hay listas de canales ni identificadores en este repositorio. No se redistribuye el binario del motor.

## Piezas

```
navegador (PWA, hls.js / HLS nativo en iPhone y Safari)
        |
        | mismo origen, clave en Authorization (y cookie HttpOnly en /v1/hls/)
        v
gateway  ----proxy HLS confinado, sesiones, salud, agenda---->  motor
                                                                (mock en CI, imagen oficial en casa)
```

| Ruta | Qué es |
|---|---|
| `packages/domain` | Catálogo, tipos HTTP compartidos, mutaciones puras, hora de Madrid, parser m3u, emparejamiento de agenda y foco de mando. Lo compartirán Tauri y Android TV. |
| `packages/gateway` | API HTTP, proxy HLS confinado por sesión, auth, emparejamiento temporal, CORS, CRUD de canales/fuentes, salud real con debounce/cooldown, agenda y copia `.bak`. |
| `packages/mock-engine` | Motor HTTP de mentira, con barras de color y fallos inyectables opt-in, para pruebas, soak y la pila por defecto. |
| `apps/web` | PWA modular con recuperación `hls.js`, watchdog nativo iOS, failover automático, editor de canales/fuentes y pestaña de Agenda. |
| `clients/desktop` | Hueco para Tauri y libmpv. |
| `clients/android-tv` | Cliente nativo Kotlin + Media3 ExoPlayer para mando en el televisor. |
| `compose.yaml` | Gateway y motor simulado. El puerto del gateway solo escucha en `127.0.0.1`. El motor no publica puertos. |
| `compose.engine.yaml` | Cambia el simulador por `ghcr.io/martinbjeldbak/acestream-http-proxy` fijado por digest. |
| `compose.lan.yaml` | Override opcional para publicar el gateway en `0.0.0.0:8080` solo en LAN doméstica. |

El simulador es la pila por defecto porque el binario oficial es de código cerrado, solo existe para x86_64 y no debe viajar dentro del repo. La imagen de Martin Bjeldbak lo descarga en su propio build, con licencia MIT para el envoltorio. Aquí solo se referencia.

## Arranque en casa, con barras de prueba

```bash
cp .env.example .env
# cambia BOOTLEAGUE_TOKEN. El valor de ejemplo se rechaza en producción.
docker compose up --build
```

Abre `http://127.0.0.1:8080`. Entra la clave. Añade un identificador de 40 caracteres hexadecimales (en el simulador cualquiera sirve) y dale a reproducir. Verás barras de color, prueba de que el vídeo cruza el gateway.

Sin Docker, en tres terminales:

```bash
npm install
npm run dev:mock
BOOTLEAGUE_TOKEN=una-clave-larga-de-casa ACE_BASE=http://127.0.0.1:6878 CATALOG_PATH=data/catalog.json npm run dev:gateway
npm run dev:web
```

La web de desarrollo está en `http://127.0.0.1:5173` y el proxy de Vite apunta al gateway.

## Humo contra un despliegue vivo

Para comprobar salud, catálogo y reproducción HLS real (una sesión a la vez, sin guardar IDs en el repo):

```bash
BOOTLEAGUE_TOKEN=tu-clave npm run smoke:live -- --base-url https://tu-maquina.tailnet.ts.net
```

Opcional: `--channels DAZN,F1` para priorizar nombres de canal, `--limit 3`, `--min-ok 1`, `--all-sources` (incluye todas las fuentes por canal ordenadas por prioridad hasta `--limit`), `--report-health` (envía el resultado real a `POST /v1/sources/:id/health`) y `--json` (imprime un único JSON estructurado por stdout sin secretos).

## Motor real en PC, iPhone y TV (Tailscale Serve y LAN)

Arranca la pila real con el motor Acestream en Docker:

```bash
docker compose -f compose.yaml -f compose.engine.yaml up --build
```

`ALLOW_REMOTE_ACCESS=yes` hace que el motor acepte al gateway, que está en otro contenedor. El puerto 6878 no se publica en el host. La API del motor no tiene clave: por eso no debe asomar a la red.

La imagen es linux/amd64. Un mini PC N100 entra. ARM no.

### Cómo conectar dispositivos

- **En el propio PC:** abre `http://127.0.0.1:8080` en Chrome, Edge, Firefox o Safari. En `compose.yaml`, `BOOTLEAGUE_SECURE_COOKIE` viene en `auto` (detecta HTTP local sin `Secure` y HTTPS con `Secure`).
- **Por Tailscale Serve (opción principal):** ejecuta `tailscale serve --bg 8080` en el equipo que corre Docker. Desde iPhone, portátil o TV dentro de la tailnet accede a `https://<maquina>.<tailnet>.ts.net`. Pon `BOOTLEAGUE_SECURE_COOKIE=true` en `.env` para que la cookie `bootleague_hls` lleve siempre `Secure` (recomendado en HTTPS). En `auto`, solo se confía en `X-Forwarded-Proto` si la petición llega desde un proxy local de confianza (p. ej. el propio `tailscale serve` en `127.0.0.1`), no desde clientes de la LAN que envíen esa cabecera a mano. No uses `tailscale funnel`. Para dar acceso a familia fuera de casa (ACLs de Tailscale, checklist iPhone/Safari y preparación pre-familia), consulta [`docs/family-access.md`](docs/family-access.md).
- **Por LAN doméstica (override opcional):** por defecto `compose.yaml` ata el gateway a `127.0.0.1:8080`. Si necesitas acceso directo sin Tailscale desde la red local, añade el override `compose.lan.yaml`:

```bash
docker compose -f compose.yaml -f compose.engine.yaml -f compose.lan.yaml up --build
```

  Mantén `BOOTLEAGUE_SECURE_COOKIE=auto` (o `false` solo en LAN privada) para que Safari en iPhone envíe la cookie `HttpOnly` sobre HTTP local.

Los puertos P2P del motor (8621) no se publican. El motor sale a buscar pares. Publicarlos en la LAN puede ayudar más adelante. No es el ajuste de esta versión.

## Clave, emparejamiento y CORS

La clave va en `Authorization: Bearer`. Si llega en la query (`token`, `access_token`, `api_key`, `apikey`) la respuesta es `400`, aunque la cabecera sea correcta. Así no acaba en historiales ni en registros de un proxy.

Para vincular un dispositivo nuevo sin teclear una clave larga (por ejemplo, con el mando del televisor), un dispositivo ya autenticado puede emitir un código numérico temporal de 6 dígitos (un solo uso, TTL de 5 minutos, máximo 5 códigos activos simultáneos) mediante `POST /v1/pairing`, y el dispositivo nuevo lo canjea con `POST /v1/pairing/redeem` (con límite de intentos fallidos).

La PWA guarda la clave en `sessionStorage` y `hls.js` la pone en cada petición del manifiesto y de los segmentos en escritorio y Android. En iPhone y Safari (HLS nativo sin `MediaSource` estándar), `POST /v1/sessions` emite una cookie `HttpOnly` firmada (`bootleague_hls`, `SameSite=Lax`, `Path=/v1/hls/`), y tanto `GET /v1/sessions/:sessionId/stat` como `GET /v1/hls/:sessionId/index.m3u8` la renuevan de forma deslizante cuando le queda menos de la mitad del TTL para soportar emisiones largas. La cookie solo autoriza lecturas `GET /v1/hls/:sessionId/...` sobre rutas reescritas pertenecientes a esa sesión activa (conjuntos LRU acotados por sesión) y nunca abre endpoints de catálogo, estadísticas, agenda, emparejamiento o gestión.

CORS no lleva `*`. Si `BOOTLEAGUE_CORS_ORIGINS` está vacío, no se envía `Access-Control-Allow-Origin`. Cuando un origen está permitido explícitamente, se incluye `Access-Control-Allow-Credentials: true`. Un `*` en la variable impide arrancar.

## Sesiones y resiliencia

Un canal abierto es una sesión del motor (`format=json` y `use_api_stop=1`). La respuesta al navegador es una ruta relativa `/v1/hls/:sessionId/index.m3u8`, nunca la URL del motor. Varios dispositivos en el mismo canal comparten esa sesión por fan-out. Cuando el último espectador suelta el canal, el gateway espera `SESSION_VIEWER_GRACE_MS` (45 s por defecto) antes de `command_url?method=stop`, para que un refresco o un corte breve de red no reinicien el motor; volver dentro de esa ventana reutiliza la sesión viva. El silencio durante `SESSION_TTL_MS` (2 minutos por defecto en `compose.yaml`: `120000`) también para la sesión.

Límites por defecto: 5 sesiones P2P simultáneas (`MAX_P2P_SESSIONS`) y 10 espectadores por sesión (`MAX_VIEWERS_PER_SESSION`). Las sesiones usan locks por `aceId` y `touch()` síncrono sin lock global para que un arranque lento no corte la reproducción de otros canales.

Si el manifiesto o un segmento todavía no están listos (o el motor supera el timeout de lectura), el gateway responde `503` con `Retry-After: 1`. En la PWA, `hls.js` aplica recuperación acotada ante errores fatales de red y media (con reseteo tras 60 s de reproducción estable), el modo nativo de iOS incluye precalentamiento y watchdog con recarga única, y si una fuente falla definitivamente el reproductor conmuta automáticamente a la siguiente fuente disponible del canal.

## API del gateway

Salvo `/health/live`, `POST /v1/pairing/redeem` y los estáticos de la PWA, las rutas de salud restantes y todas las rutas bajo `/v1/` exigen sesión. En el listener admin, `/health` y `/health/ready` aceptan `Authorization: Bearer` o cookie de sesión. Las lecturas HLS admiten además la cookie `bootleague_hls`.

| Método y ruta | Función |
|---|---|
| `GET /health/live` | Liveness del proceso. Abierto en el listener admin y en el público. No consulta el motor. |
| `GET /health`, `/health/ready` | Estado del proceso y del motor (sin exponer `aceId` ni estadísticas). En el listener admin exigen sesión. Ejemplos: `curl -fsS http://127.0.0.1:8080/health/live` y `curl -fsS -H "Authorization: Bearer ${BOOTLEAGUE_TOKEN}" http://127.0.0.1:8080/health/ready`. |
| `POST /v1/pairing` | Genera en memoria un código de 6 dígitos de un solo uso (TTL 5 min, máx. 5 activos, `201`). Exige Bearer. |
| `POST /v1/pairing/redeem` | Canjea `{ "code": "123456" }` sin Bearer (`201 { token }`, `400 invalid_code`, `401 pairing_invalid_or_expired`, `429 too_many_attempts`). |
| `GET /v1/stats` | Sesiones activas, espectadores y TTL restante. |
| `POST /v1/sessions` | Abre o reutiliza sesión para `aceId` (`201`) y emite la cookie `bootleague_hls`. |
| `GET /v1/sessions/:sessionId/stat` | Telemetría real del motor (`status`, `peers`, `progress`, `speedDown`) y renovación deslizante de la cookie HLS. |
| `DELETE /v1/sessions/:sessionId/viewers/:playbackId` | Libera un espectador (sin body); si era el último, para la sesión en el motor. |
| `DELETE /v1/sessions/:sessionId` | Parada forzada inmediata de toda la sesión. |
| `DELETE /v1/hls/auth` | Revoca la cookie `bootleague_hls` (`Max-Age=0`). |
| `GET /v1/hls/:sessionId/index.m3u8` | Proxy y reescritura del manifiesto hacia rutas internas del gateway, con renovación deslizante de la cookie HLS. |
| `GET /v1/hls/:sessionId/media?path=...` | Proxy de sub-playlists y segmentos (con soporte `Range`/`206`), confinado a las rutas reescritas de esa sesión (`403` en cualquier otra ruta). |
| `GET /v1/catalog` | Devuelve el catálogo completo (`channels`, `sources`, `events`). |
| `POST /v1/channels` | Crea un canal y su fuente (`201`). |
| `PATCH /v1/channels/:channelId` | Edita nombre, grupo, emisora, alias y deportes del canal. |
| `DELETE /v1/channels/:channelId` | Borra un canal y sus fuentes conservando los eventos. |
| `POST /v1/channels/:channelId/sources` | Añade una fuente adicional a un canal (`201`). |
| `PUT /v1/channels/:channelId/sources/order` | Reordena atómicamente las prioridades de las fuentes de un canal. |
| `PATCH /v1/sources/:sourceId` | Edita etiqueta, calidad o prioridad de una fuente. |
| `DELETE /v1/sources/:sourceId` | Borra una fuente individual (`409` si es la última fuente del canal). |
| `POST /v1/sources/:sourceId/health` | Registra salud real (`ok: boolean`) con persistencia agrupada por debounce (15 s por defecto) y cooldown ante fallos encadenados. |
| `POST /v1/import/m3u` | Importa un texto m3u (máximo 500 canales) aceptando solo `acestream://` con 40 hexadecimales. |
| `GET /v1/events` | Lista eventos de la agenda con filtros opcionales `from`, `to` y `sport`. |
| `POST /v1/events` | Crea un evento en la agenda (`201`). |
| `POST /v1/events/import` | Sustituye de forma idempotente los eventos de una `source` (máximo 1000 eventos) sin tocar canales ni fuentes. |
| `DELETE /v1/events/:eventId` | Borra un evento de la agenda. |

## Catálogo, salud real y agenda

`data/catalog.json` (no se versiona) guarda canales, fuentes y eventos. El ejemplo está en `data/catalog.example.json`. Antes de sobrescribir un catálogo válido se guarda una copia atómica `catalog.json.bak`, y si el archivo principal aparece corrupto al arrancar se recupera automáticamente desde `.bak`.

Cada fuente guarda su salud observada (`checks`, `ok`, `lastOkAt`). El gateway solo anota `ok: false` cuando falla la apertura en el motor; la salud positiva la reporta el cliente tras reproducir vídeo real, sin inventar porcentajes. La escritura en disco se agrupa con debounce (15 s por defecto) y reencola el lote si falla el volcado. Desde la interfaz se pueden editar canales, añadir/reordenar/borrar fuentes, importar listas m3u y gestionar la pestaña de Agenda.

Los eventos de agenda guardan `startsAt` en UTC (o fecha `YYYY-MM-DD` con `timeKnown: false` cuando la hora está por confirmar) y se muestran siempre en `Europe/Madrid`. La vista de Agenda empareja cada evento con los canales del usuario por emisora y deporte para lanzar el directo en un clic.

## Comprobaciones

```bash
make check
```

Encadena `typecheck`, `lint`, tests unitarios e integración (`npm test`), `build`, integración HTTP (`scripts/smoke.mjs`) y extremo a extremo con Playwright (reproducción, CRUD de canales/fuentes, Agenda y accesibilidad con axe en claro, oscuro y móvil 390 px). La pila de integración sube con Docker Compose; si Docker no alcanza la red del contenedor, el script prueba la misma ruta en el host.

Comprobaciones adicionales:

- Tests unitarios de la PWA: `npm test -w @bootleague/web`
- Tests de carga y concurrencia en proceso: `packages/gateway/test/load.test.ts`
- Job `resilience` en CI (`.github/workflows/ci.yml`): ejecuta los tests de fallos de `packages/mock-engine`, el soak contra mock-engine y gateway en proceso (`node --import tsx scripts/soak.mjs`) y la validación de `docker compose -f compose.yaml -f compose.engine.yaml config`.

## Decisiones

- TypeScript en un solo lenguaje para el dominio, el gateway y la PWA. acexy hace un multiplexado parecido en Go, con licencia GPL-3.0: se ha mirado la idea, no el código.
- Node `http` en el gateway, sin Express. El proxy de segmentos se queda en la librería estándar.
- hls.js (Apache-2.0) en la web. El escritorio, cuando llegue, puede usar libmpv con la misma ruta y la cabecera `Authorization`, como hace Kiro con Tauri.
- El motor no se copia. Se tira de la imagen oficial en el momento de ejecutar.

## Renombrado desde Bootlyga

El proyecto y las variables de entorno pasaron de `bootlyga` / `BOOTLYGA_*` a `bootleague` / `BOOTLEAGUE_*`. En despliegues existentes, actualiza `.env`, secrets de CI y compose antes de reiniciar. En Android TV, desinstala una vez el APK de prueba con `applicationId` `es.bootlyga.tv` antes de instalar `es.bootleague.tv`.

## Licencias de lo que sí se incluye

Código de BootLeague: MIT, ver `LICENSE`.

Fuentes OFL en el build de la web: Archivo, IBM Plex Mono y Doto. Copias de la licencia en `third_party/fonts/`.

hls.js: Apache-2.0.

El filtro antislop es MIT. Ver `third_party/antislop/LICENSE`.
