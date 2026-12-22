# Android TV

Cliente nativo para Android TV y Google TV. Habla con el mismo gateway HTTP que la PWA: catálogo, agenda, sesiones Acestream proxy y HLS con cabecera `Authorization`.

El motor no corre en el televisor. Corre en el PC de casa y se alcanza por la LAN o por Tailscale, con el gateway publicado solo en la red de confianza.

## Requisitos

- JDK 17
- Android SDK con `compileSdk` 35 (API 35)
- Un gateway Bootlyga accesible desde el televisor (misma clave Bearer que en la PWA)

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

En **Ajustes** dentro de la app:

1. **URL del gateway**: por ejemplo `http://192.168.1.10:8080` en LAN o la IP de Tailscale (`100.x.x.x`) con el puerto del compose.
2. **Token Bearer**: la misma clave que `BOOTLYGA_TOKEN` en el servidor. No va en la query.

Pulsa **Probar conexión** (llama a `GET /v1/catalog`) y guarda.

La app permite HTTP en redes privadas (`network_security_config.xml`): localhost, LAN `10/8`, `192.168/16`, `172.16/12` y CGNAT Tailscale `100.64/10`.

## Uso con mando

- **Canales**: grupos con D-pad, reproducción al confirmar un canal.
- **Agenda**: eventos de `GET /v1/events`, con enlaces a canales del catálogo cuando coinciden emisoras o deporte.
- **Reproductor**: ExoPlayer con HLS del gateway; failover entre fuentes del canal; `DELETE /v1/sessions/:sessionId/viewers/:playbackId` al salir.

## CI

El workflow `.github/workflows/android-tv.yml` ejecuta tests unitarios y genera el APK debug en cada cambio bajo `clients/android-tv/`.