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

En **Ajustes** de la app usa esa URL y un **código de emparejamiento de 6 dígitos** que muestra la PWA, o el **token Bearer** si ya lo tienes.

Tailscale no usa Funnel: el acceso queda dentro del tailnet.

### LAN doméstica

El `compose.yaml` por defecto publica el gateway en `127.0.0.1`. Para que el televisor llegue por la red local, levanta el stack con `compose.lan.yaml` (misma clave `BOOTLEAGUE_TOKEN`, puerto accesible en la LAN).

Ejemplo de URL en Ajustes: `http://192.168.1.10:8080`.

### Seguridad HTTP y validación en la app

`network_security_config.xml` permite tráfico sin cifrar en Android porque el gateway doméstico suele ir por HTTP en red de confianza.

Además, `GatewayUrl.kt` **solo acepta `http://` en hosts locales o privados**: `localhost`, `127.0.0.1`, `10.0.0.0/8`, `192.168.0.0/16`, `172.16.0.0/12`, CGNAT Tailscale `100.64.0.0/10`, nombres `*.local` y `*.ts.net`. Cualquier otro host exige `https://`.

### Emparejamiento rápido

1. **URL del gateway** (Tailscale `https://…ts.net` o LAN).
2. **Código de 6 dígitos** generado en la PWA (`POST /v1/pairing/redeem` en el gateway).
3. **Canjear código y guardar**: la app guarda el token Bearer devuelto.

También puedes pegar el token manualmente (misma clave que `BOOTLEAGUE_TOKEN` en el servidor). No va en la query.

Con **código de 6 dígitos**, usa solo **Canjear código y guardar** (el código es de un solo uso; no hay «Probar conexión» en ese modo). Con **token manual**, puedes **Probar conexión** (`GET /v1/catalog`) antes de **Guardar y continuar**.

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