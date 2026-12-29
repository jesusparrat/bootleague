# Android TV

Cliente nativo para Android TV y Google TV. Habla con el mismo gateway HTTP que la PWA: catálogo, agenda, sesiones Acestream proxy y HLS con cabecera `Authorization`.

El motor no corre en el televisor. Corre en el PC de casa y se alcanza por Tailscale o por la LAN, con el gateway publicado solo en la red de confianza.

## Requisitos

- JDK 17
- Android SDK con `compileSdk` 35 (API 35)
- Un gateway BootLeague accesible desde el televisor

## Compilar en local

Desde esta carpeta:

```bash
./gradlew testDebugUnitTest assembleDebug
```

El APK debug queda en `app/build/outputs/apk/debug/app-debug.apk`.

## Instalar por ADB

Con el televisor en modo desarrollador y la IP en la misma red:

```bash
adb connect 192.168.1.50:5555
adb install -r app/build/outputs/apk/debug/app-debug.apk
```

En emulador de Android TV, el gateway del host suele ser `http://10.0.2.2:8080`.

## Conexión al gateway

### Tailscale Serve (recomendado)

Expón el gateway con HTTPS en tu tailnet, por ejemplo:

`https://<maquina>.<tailnet>.ts.net`

En **Ajustes** de la app usa esa URL y vincula la TV con el código de 8 caracteres (`XXXX-XXXX`) desde la PWA, o con **Clave manual** si administras el servidor.

Tailscale no usa Funnel: el acceso queda dentro del tailnet.

### LAN doméstica

La app exige **HTTPS** fuera de `localhost` (`127.0.0.1` / `::1`). Para acceder desde la red local o desde la tailnet, expón el gateway con TLS mediante **Tailscale Serve** (`https://<maquina>.<tailnet>.ts.net`) o un proxy inverso HTTPS (Caddy).

### Seguridad HTTP y validación en la app

`network_security_config.xml` bloquea por defecto el tráfico sin cifrar (`cleartextTrafficPermitted="false"`) y solo permite `http://` hacia `localhost` y `127.0.0.1`.

Además, `GatewayUrl.kt` **solo acepta `http://` en loopback local** (`localhost`, `127.0.0.1` y `::1`). Cualquier otro destino (redes privadas RFC1918, `100.64.0.0/10`, `*.local`, `*.ts.net` o dominios públicos) exige `https://`. Si un dispositivo tiene guardada una URL `http://` antigua fuera de loopback, la app no la convierte en silencio a `https://`: abre **Cambiar servidor** con un aviso claro para que indiques la dirección HTTPS.

### Emparejamiento rápido (Device Flow)

1. Si la compilación incluye `BOOTLEAGUE_DEFAULT_SERVER_URL`, la tele arranca lista con ese servidor y solo tienes que pulsar **Obtener código para vincular** (sin escribir con el mando). También puedes pulsar **Cambiar servidor** para elegir del historial de URLs o escribir otra dirección.
2. En tu móvil abre BootLeague > **Ajustes** > **Vincular TV** e introduce el código de 8 caracteres (`XXXX-XXXX`).
3. La tele recibe y guarda su token de lector automáticamente.

Para administración en red privada también existe el modo **Clave manual**, con **Probar conexión** (`GET /v1/catalog`) antes de **Guardar y continuar**.

### Servidor por defecto en build (`BOOTLEAGUE_DEFAULT_SERVER_URL`)

El workflow `.github/workflows/android-tv.yml` acepta la Repository Variable opcional `BOOTLEAGUE_DEFAULT_SERVER_URL` e inyecta su valor en `BuildConfig.DEFAULT_SERVER_URL`.

- **Dato público:** esta URL queda incrustada en texto plano dentro del APK. Nunca incluyas tokens, credenciales (`user:pass@`) ni rutas privadas.
- **Validación estricta en compilación y ejecución:** `app/build.gradle.kts` valida `BOOTLEAGUE_DEFAULT_SERVER_URL` **antes** de llamar a `buildConfigField()` y falla la compilación si contiene `userinfo` (`usuario:clave@`), query, fragmento, esquema no HTTP(S) o HTTP fuera de loopback, impidiendo que se empaqueten credenciales en `BuildConfig` ni en el APK. En ejecución, `DefaultServerConfig.sanitize()` vuelve a validar el valor.
- **Sin autoconexión:** aunque haya servidor por defecto, la app nunca abre conexiones ni inicia el flujo de vinculación automáticamente al arrancar; siempre requiere acción explícita del usuario.

## Uso con mando

- **Canales**: grupos con D-pad, reproducción al confirmar un canal.
- **Agenda**: visible solo si hay eventos en el catálogo; enlaces a canales cuando coinciden emisoras o deporte.
- **Reproductor**: ExoPlayer con HLS del gateway; tolerancia a `503` al arrancar el motor; failover entre fuentes; `DELETE /v1/sessions/:sessionId/viewers/:playbackId` al salir o al pasar a segundo plano (se reabre la sesión al volver).

## CI

El workflow `.github/workflows/android-tv.yml` ejecuta tests unitarios y genera el APK debug en cada cambio bajo `clients/android-tv/`.

## Releases firmadas y actualización OTA

Las versiones de producción para Android TV se publican con una etiqueta `android-tv-vX.Y.Z` que tiene que coincidir con `versionName` en `app/build.gradle.kts`, y un `versionCode` entero estrictamente creciente respecto a la release anterior de Android TV.

### Configuración única (Jesús)

1. Crear el keystore de release (guardar copia de seguridad fuera del repositorio):

```bash
keytool -genkeypair -v \
  -keystore bootleague-tv-release.jks \
  -alias bootleague-tv \
  -keyalg RSA -keysize 2048 -validity 10000 \
  -storetype JKS
```

2. Añadir estos secretos en GitHub (Settings → Secrets and variables → Actions):

| Secret | Valor |
|--------|--------|
| `BOOTLEAGUE_KEYSTORE_BASE64` | Salida de `base64 -w0 bootleague-tv-release.jks` (en macOS: `base64 -i bootleague-tv-release.jks`) |
| `BOOTLEAGUE_STORE_PASSWORD` | Contraseña del keystore |
| `BOOTLEAGUE_KEY_ALIAS` | Alias de la clave (por ejemplo `bootleague-tv`) |
| `BOOTLEAGUE_KEY_PASSWORD` | Contraseña de la clave |

3. Subir una release: incrementar `versionCode` y `versionName` en `app/build.gradle.kts`, commit, etiqueta y push:

```bash
git tag android-tv-v0.2.0
git push origin android-tv-v0.2.0
```

El workflow de release firma el APK, genera `latest.json` (URL del APK, SHA-256, `minSdk`, notas) y adjunta ambos a la GitHub Release de esa etiqueta.

### Cambio de debug a release en el televisor

El APK debug y el firmado no comparten firma. La primera vez que instales una release firmada, desinstala la app debug y instala la release (OTA desde Ajustes o descarga manual desde la release).

### Buscar actualización en la app

En **Ajustes**, **Buscar actualización** consulta la API de GitHub Releases del repositorio público, elige la release más reciente con etiqueta `android-tv-v*`, descarga `latest.json` y el APK por HTTPS, verifica SHA-256 y abre el instalador del sistema. Hace falta permitir «Instalar aplicaciones desconocidas» para BootLeague TV si el sistema lo pide.