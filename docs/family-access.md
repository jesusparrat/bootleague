# Acceso familiar, instalación en móvil/TV y política de firma

Esta guía recoge el funcionamiento para familiares en **móvil (PWA)** y **televisor (Android TV / Fire TV)**, la política de firma/OTA y los controles operativos del propietario.

Para elegir y desplegar la exposición pública con Caddy (Opción A: DIGI Conexión Plus en puerto `8443`, u Opción B: Hetzner CPX02 + túnel Tailscale en puerto `443`), consulta [docs/public-exposure.md](./public-exposure.md).

---

## 1. Flujo familiar sin Tailscale (Fases 1 a 3)

Cuando actives la exposición pública detrás de Caddy ([docs/public-exposure.md](./public-exposure.md)), ningún familiar necesita instalar Tailscale ni conocer la clave maestra `BOOTLEAGUE_TOKEN`:

1. **Crear cuenta e invitación (propietario en listener privado):** desde **Ajustes -> Cuentas e invitaciones**, crea una cuenta para el familiar y pulsa **Crear invitación**. Se genera un enlace de **un solo uso** con caducidad de **72 horas** en el fragmento (`https://<dominio>[:8443]/#invite=<token>`, nunca en query string).
2. **Activar en el móvil (canje manual):** el familiar abre el enlace en su navegador (en iPhone, siempre en **Safari**), pulsa **Activar mi acceso** (`POST /v1/invites/redeem`) y recibe una cookie de sesión `bootleague_session` de **30 días** (`HttpOnly`, `Secure`, `SameSite=Lax`). El canje nunca ocurre automáticamente al cargar la URL. Al pulsar **Cerrar sesión** (`POST /v1/auth/logout`), el servidor revoca ese dispositivo al momento y cualquier cookie copiada deja de valer (`401`).
3. **Vincular la tele sin escribir contraseñas (Device Flow):** el APK de TV no lleva el dominio público horneado. En el primer arranque, escribe la dirección HTTPS del servidor y pulsa **Obtener código para vincular**. La tele muestra un código de **8 caracteres** sin caracteres ambiguos (por ejemplo `K7M9-P4X2`, caduca en 10 minutos). El familiar entra en BootLeague desde su móvil -> **Ajustes -> Vincular TV**, introduce ese código y la tele entra automáticamente como `lector` ligada a la misma cuenta. Los televisores ya configurados conservan su URL y token cifrado tras cualquier actualización OTA.
4. **Revocación instantánea en cascada:** si revocas la cuenta desde **Ajustes -> Cuentas e invitaciones**, se invalidan al instante todas sus invitaciones pendientes, todos sus dispositivos (móvil y TV), sus cookies y cualquier stream HLS en curso (`AbortController` por espectador), sin afectar al resto de familiares viendo el mismo canal.
5. **Portada pública discreta y sin indexación:** sin sesión activa, la web solo muestra el nombre de la aplicación y el acceso. El listener público sirve `robots.txt` (`Disallow: /`) y la cabecera `X-Robots-Tag: noindex, nofollow`, y la build de producción no genera ni sirve archivos `.map`.

---

## 2. Cliente móvil oficial: PWA en Android e iOS

La **PWA** es el cliente móvil oficial para Android e iOS. No se mantiene ni se distribuye una APK móvil independiente.

### Instalación en Android (Chrome)

1. Si abriste el enlace de invitación desde WhatsApp u otra app, pulsa el menú superior y elige **Abrir en Chrome**.
2. Pulsa **Activar mi acceso**.
3. Abre el menú de Chrome y pulsa **Instalar aplicación** o **Añadir a pantalla de inicio**.

### Instalación en iPhone / iPad (Safari)

El orden en iOS es importante porque **en iOS la cookie de sesión se copia una sola vez al añadir a pantalla de inicio, y `localStorage` no se copia**:

1. Si recibiste el enlace en WhatsApp, Telegram o Instagram, **no lo actives dentro del navegador integrado**. Pulsa **Copiar enlace para Safari** (o el icono de brújula) y ábrelo en **Safari**.
2. En **Safari**, pulsa **Activar mi acceso** para recibir la cookie de sesión de 30 días.
3. Una vez dentro de BootLeague en Safari, pulsa **Compartir -> Añadir a pantalla de inicio**. La app instalada recibirá esa cookie al crearse.
4. Si tras una actualización aparece un aviso al cargar el catálogo, pulsa **Recargar sin caché** en el propio banner.
5. Si usas Tailscale en lugar de dominio público y falla `*.ts.net`, desactiva **Retransmisión privada de iCloud** en **Ajustes de iOS -> tu nombre -> iCloud -> Retransmisión privada**.

---

## 3. Guía de instalación en Fire TV y Google TV / Android TV

La distribución oficial de la app de TV se mantiene mediante **GitHub Releases y OTA directa** (`latest.json` + APK firmado, actualmente `android-tv-v0.3.3`, `versionCode = 8`).

### Instalación en Amazon Fire TV (Downloader con URL corta)

Fire TV (Fire OS) no incluye Google Play Store ni Google Play Protect, por lo que la instalación y las actualizaciones OTA directas no muestran avisos de Play Protect.

1. En el Fire TV, instala la app gratuita **Downloader** desde la Amazon Appstore.
2. Habilita permisos de instalación para Downloader:
   - Abre **Configuración -> Mi Fire TV -> Acerca de** y pulsa **7 veces** sobre el nombre del dispositivo hasta activar **Opciones para desarrolladores**.
   - Entra en **Opciones para desarrolladores -> Instalar apps desconocidas** y activa el permiso **únicamente para Downloader** (y más adelante para **BootLeague** cuando haga su primera actualización OTA).
3. Abre **Downloader**, escribe la URL corta del servidor:
   `https://<tu-dominio>[:8443]/tv`
   (Caddy redirige con `302` directamente al último APK firmado en GitHub Releases, sin tener que teclear la URL larga de GitHub con el mando).
4. Cuando termine la descarga, pulsa **Instalar** y luego **Abrir**.
5. En la pantalla de bienvenida de BootLeague, escribe la URL del servidor (`https://<tu-dominio>[:8443]`) y pulsa **Obtener código para vincular**. Aprueba el código de 8 caracteres desde tu móvil en **Ajustes -> Vincular TV**.

### Instalación en Google TV / Android TV (aviso de Google Play Protect)

Al instalar un APK firmado con certificado independiente y con permiso `REQUEST_INSTALL_PACKAGES` (necesario para recibir actualizaciones OTA sin Play Store), **Google Play Protect** suele mostrar un aviso de «Aplicación no reconocida» o «Aplicación bloqueada por Play Protect».

- **No desactives Google Play Protect de forma global** en el televisor.
- Procedimiento seguro:
  1. Instala **Downloader** (o **Send Files to TV**) desde Google Play Store.
  2. En **Ajustes del televisor -> Aplicaciones -> Seguridad y restricciones -> Fuentes desconocidas**, concede permiso únicamente a Downloader (y a BootLeague para futuras OTA).
  3. Descarga el APK desde `https://<tu-dominio>[:8443]/tv` (o directamente desde `https://github.com/jesusparrat/bootleague/releases`, comprobando si lo deseas el SHA-256 contra `latest.json`).
  4. Al lanzar el instalador, si aparece la ventana de Play Protect, pulsa **Más detalles -> Instalar de todas formas** (y si ofrece enviar el archivo a analizar, puedes aceptarlo).
  5. Abre BootLeague, introduce la URL del servidor y vincula la tele con el código de 8 caracteres desde **Ajustes -> Vincular TV** en el móvil.

### Actualizaciones OTA en ambos televisores

Para futuras versiones, abre **Ajustes** en la app de TV y pulsa comprobar actualización: la app consulta directamente `latest.json` en GitHub Releases por HTTPS (sin depender de ningún dominio horneado), verifica el **SHA-256**, `applicationId`, `versionCode` superior y la continuidad de la firma antes de abrir el instalador del sistema. Al actualizar, se conservan la dirección del servidor y la sesión guardada en el dispositivo.

---

## 4. Acceso privado de administración mediante Tailscale

La administración (añadir/editar canales, importar M3U, comprobar catálogo, gestionar cuentas, invitaciones y dispositivos) permanece **exclusivamente** en el listener privado (`127.0.0.1:8080`) servido a tu tailnet por `tailscale serve`:

```powershell
tailscale status
tailscale serve status
tailscale funnel status
docker compose -f compose.yaml -f compose.engine.yaml ps
```

Qué debes confirmar:

- En `tailscale serve status`, el puerto admin `:443 -> http://127.0.0.1:8080` es accesible **solo** para tu usuario administrador (revisa las reglas `grants` en **Access Controls**, recordando que son aditivas y que `tag:bootleague` solo debe estar asignado a tu servidor doméstico).
- En `tailscale funnel status`, BootLeague **no** tiene Funnel activo. Si existe un Funnel ajeno en `:8443`, verifica que no expone nada sensible o desactívalo con `tailscale funnel --https=8443 off`.
- En `docker compose ... ps`, `engine` no publica ningún puerto en el host y el puerto `8080` solo escucha en `127.0.0.1`.

---

## 5. Política del keystore de firma

**Se conserva el keystore actual que firmó `android-tv-v0.3.3` (`versionCode = 8`). No se genera un keystore nuevo ni se rota la clave de forma rutinaria.**

- **Por qué no rotar por rutina:** `OtaUpdateRepository.signingFingerprintsMatch()` comprueba la continuidad de firma entre el APK instalado y el descargado (para un único firmante exige una intersección no vacía de huellas de certificado; para múltiples firmantes exige igualdad exacta de los conjuntos). Cambiar el certificado por una clave nueva rompe las actualizaciones OTA y obliga a desinstalar y reinstalar manualmente en cada televisor.
- **Cuándo rotar:** únicamente ante sospecha real de compromiso o dentro de una migración planificada.
- **Copia de seguridad cifrada (tarea del propietario):** guarda una copia cifrada del `.jks` y sus credenciales fuera del repositorio y verifica que los cuatro secretos de GitHub Actions (`BOOTLEAGUE_KEYSTORE_BASE64`, `BOOTLEAGUE_STORE_PASSWORD`, `BOOTLEAGUE_KEY_ALIAS`, `BOOTLEAGUE_KEY_PASSWORD`) corresponden al certificado vigente.
