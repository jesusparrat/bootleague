# Instrucciones para agentes

BootLeague es el reproductor de directos de Jesús. El motor Acestream va aparte. Este repo no es una lista de canales.

## Qué no se hace

- No se empuja a `main`. Cada cambio va en una rama y en un pull request. No se fusiona sin que Jesús lo diga.
- No se añaden listas m3u, identificadores Acestream ni enlaces a emisiones concretas. El usuario trae los suyos. Un test de higiene falla si cuela el identificador que estaba en el README viejo de iptv-player.
- No se vende ni se copia el binario del motor. La imagen `ghcr.io/martinbjeldbak/acestream-http-proxy` se referencia por digest en `compose.engine.yaml`. El simulador de `packages/mock-engine` es lo que usa CI.
- No se abre un puerto público. Compose publica el gateway solo en `127.0.0.1`. El acceso de fuera es Tailscale, sin Funnel.
- La clave no viaja en la query. CORS no usa `*`.
- No se cambia la dirección visual de `DESIGN.md` sin que Jesús lo apruebe.

## Idioma y texto

Español de España en la interfaz, el README y este archivo. Horas de pantalla en `Europe/Madrid`. Lo que se guarda, en UTC.

Sin raya larga (el carácter em dash) en texto escrito ni en la interfaz. Coma, punto, dos puntos o paréntesis.

Sin cifras inventadas. Si el motor no ha contestado, se dice. No se pinta un porcentaje de salud que el código no calcula.

## Diseño

`DESIGN.md` fija tokens, fuentes y el uso del amarillo. El filtro antislop está en `third_party/antislop/` (MIT). Modo de este repo: during. Se aplica al escribir. Al terminar, se recorre la interfaz de verdad: vacío, error, reproducción, claro, oscuro, ancho de móvil.

## Comprobaciones obligatorias antes de dar por hecho un cambio

Regla dura para cualquier agente (Cursor, Grok, Composer u otro): **no se considera hecho un cambio hasta que `make check` pase en local**. No se empuja a `main`: siempre rama nueva y pull request.

Ejecuta todo, en este orden, y deja el resultado en la descripción del PR. Si algo falla, se corrige la causa. No se desactiva un check ni se afloja la tolerancia para que pase.

```bash
make check
```

`make check` encadena: typecheck, lint, tests unitarios (`npm test`), build, integración y extremo a extremo (Playwright con la PWA contra el gateway con el motor simulado en Docker: reproducción del stream, CRUD de canales y fuentes, Agenda y barrido de accesibilidad con axe). La integración HTTP usa `scripts/smoke.mjs` antes del navegador.

Los tests unitarios propios de la PWA se ejecutan con `npm test -w @bootleague/web`. En CI (`.github/workflows/ci.yml`), además del job `check`, corre el job `resilience` con los tests de fallos de `packages/mock-engine`, el script `scripts/soak.mjs` y la validación de sintaxis de `compose.yaml` + `compose.engine.yaml`.

Los tests de carga y concurrencia viven en `packages/gateway/test/load.test.ts` y hablan con el simulador en proceso. No hace falta el binario Acestream.

## Mapa

- `packages/domain`: contrato congelado de `Channel`, `Source`, `AgendaEvent`, tipos HTTP (`api.ts`), mutaciones puras (`mutate.ts`) y helpers de ordenación de fuentes y emparejamiento de eventos (`playback.ts`). Los eventos se conservan al editar canales.
- `packages/gateway/src/engine.ts`: único sitio que conoce el HTTP API del motor (`format=json`, `command_url?method=stop`).
- `packages/gateway/src/sessions.ts`: fan-out, locks por `aceId`, `touch()` síncrono sin lock global, límites, TTL de inactividad y conjuntos LRU acotados de rutas HLS permitidas por sesión.
- `packages/gateway/src/catalogStore.ts` y `healthTracker.ts`: persistencia atómica de `catalog.json` con copia `.bak` y recuperación ante corrupción, y salud real de fuentes (`Source.health`) con debounce y cooldown.
- `apps/web`: PWA modular con reproducción (`hls.js` con recuperación acotada y HLS nativo en iPhone/Safari con watchdog), failover automático entre fuentes, edición de canales y fuentes con salud real y vista de Agenda en `Europe/Madrid`. El foco de mando está en `packages/domain/src/focus.ts`.
- `clients/desktop` y `clients/android-tv`: todavía sin código. Leen el mismo gateway.

## Huecos a propósito

- Tauri + libmpv y el cliente de Android TV: después de que la PWA lleve un tiempo en casa.
