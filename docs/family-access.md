# Acceso fuera de casa, distribución y política de firma

BootLeague mantiene el gateway cerrado a Internet: Compose solo publica en `127.0.0.1:8080`, el motor AceStream nunca expone puertos y no se activa `tailscale funnel` para BootLeague. Esta guía recoge las decisiones acordadas para acceso familiar seguro (D8), cliente móvil oficial (D5), distribución de Android TV y Fire TV (D6), y conservación del keystore de firma (D7).

## 1. Acceso remoto mediante Tailscale (D8)

### Opción A (recomendada): invitar a tu tailnet con ACL estricta

1. En el panel de administración de Tailscale, invita a la cuenta del familiar como usuario de tu tailnet.
2. En **Access Controls**, limita su grupo para que solo pueda llegar al puerto `443` de `msi-jesus` (sin acceso al resto de tu red ni a otros puertos del equipo):

```json
{
  "groups": {
    "group:familia": ["familiar@ejemplo.com"]
  },
  "tagOwners": {
    "tag:bootleague": ["autogroup:admin"]
  },
  "grants": [
    {
      "src": ["group:familia"],
      "dst": ["tag:bootleague"],
      "ip": ["tcp:443"]
    }
  ]
}
```

3. Etiqueta **exclusivamente** `msi-jesus` con `tag:bootleague`. Si otro equipo comparte esa etiqueta, también recibirá acceso por `tcp:443`.
4. **Las reglas `grants` son aditivas:** añadir este fragmento a una política que ya tenga reglas más amplias (por ejemplo `src: ["*"]` o `autogroup:member`) no elimina los permisos previos. Revisa la política completa en **Access Controls** y elimina o restringe cualquier concesión más amplia aplicable a `group:familia` antes de invitar usuarios.
5. Comprueba que `tailscale serve --bg 8080` está activo (solo tailnet, **nunca** `tailscale funnel`) y que `BOOTLEAGUE_SECURE_COOKIE=true` figura en `.env`.

### Opción B (alternativa): compartir solo el nodo (`Share`)

Si el familiar ya tiene su propia tailnet, puedes compartirle únicamente `msi-jesus` desde **Share**. Ambos deben tener **MagicDNS** activo para resolver `https://<equipo>.<tailnet>.ts.net` con el certificado HTTPS de `tailscale serve`.

### Comprobar que no existen exposiciones públicas alternativas

Ejecuta estas comprobaciones en el equipo servidor (el repositorio no puede verificarlas por sí mismo):

```powershell
tailscale status
tailscale serve status
tailscale funnel status
docker compose -f compose.yaml -f compose.engine.yaml ps
```

Qué debes confirmar:

- **Política efectiva de Tailscale:** los comandos locales no demuestran por sí solos qué permite la ACL de la tailnet. En el panel de administración de Tailscale (**Access Controls** -> pruebas/preview de política o desde una cuenta de `group:familia`), verifica explícitamente que `group:familia` **solo** alcanza `msi-jesus:443`, que `tag:bootleague` no está asignado a ningún otro equipo y que no existen otras reglas `grants`/`acls` que amplíen el acceso hacia otros puertos o nodos.
- En `tailscale serve status`, BootLeague aparece solo como servicio de tailnet en `:443 -> http://127.0.0.1:8080`.
- En `tailscale funnel status`, BootLeague **no** tiene Funnel activo.
- En `docker compose ... ps`, `gateway` solo escucha en `127.0.0.1:8080->8080/tcp` y `engine` no publica puertos en el host.
- **Revisión obligatoria del Funnel ajeno en `:8443`:** antes de invitar familiares, revisa el Funnel detectado en `:8443 -> 127.0.0.1:9494` (ajeno a BootLeague). Confirma que no expone el gateway ni ningún servicio sensible y desactívalo con `tailscale funnel --https=8443 off` si ya no es necesario.

## 2. Emparejar dispositivos nuevos sin dar la clave maestra

Nunca hace falta compartir `BOOTLEAGUE_TOKEN`:

1. En un dispositivo con rol `admin`, abre **Emparejar** y genera un código de 6 dígitos (caduca en 5 minutos y es de un solo uso) o copia el enlace directo con `?pair=XXXXXX`.
2. El dispositivo nuevo entra como **`lector`**: puede ver el catálogo, la Agenda y reproducir directos, pero no puede borrar canales, importar listas ni ejecutar `POST /v1/catalog/check`.
3. Para cortar el acceso de un dispositivo concreto, entra en **Ajustes -> Dispositivos** y revócalo.
4. Si quieres gestionar canales o lanzar **Comprobar catálogo** desde tu teléfono principal, asígnale rol **`admin`** desde **Ajustes -> Dispositivos**.

## 3. Cliente móvil oficial: PWA en Android e iOS (D5)

La **PWA** es el cliente móvil oficial de BootLeague tanto para Android como para iOS. No se mantiene ni se distribuye una APK móvil independiente (evita mantenimiento duplicado y avisos de instalación externa en teléfonos).

### Instalación en Android

1. Con Tailscale conectado en el móvil, abre la URL HTTPS de `tailscale serve` en Chrome (u otro navegador compatible).
2. Abre el menú del navegador y pulsa **Instalar aplicación** o **Añadir a pantalla de inicio**.
3. Empareja el dispositivo una vez con un código de 6 dígitos desde **Emparejar**.

### Instalación y particularidades en iOS / Safari

1. Con Tailscale conectado en el iPhone, abre la URL HTTPS de `tailscale serve` en Safari.
2. Pulsa **Compartir -> Añadir a pantalla de inicio** para abrir BootLeague a pantalla completa.
3. Empareja el dispositivo desde la propia app añadida a la pantalla de inicio.

Limitaciones reales de Safari/iOS que conviene conocer:

- **Almacenamiento separado:** Safari y la PWA instalada en la pantalla de inicio no comparten `sessionStorage`. Emparejar en Safari no deja automáticamente emparejada la PWA instalada.
- **Retransmisión privada de iCloud:** cuando está activa en Safari, enruta el tráfico por los relays de Apple y puede impedir resolver `*.ts.net`. Desactívala en **Ajustes de iOS -> tu nombre -> iCloud -> Retransmisión privada** (o por red Wi-Fi/móvil) si falla la conexión. Como comprobación rápida, abre `https://<equipo>.<tailnet>.ts.net/health`.
- **Reproducción y segundo plano:** la PWA depende de las restricciones de Safari/WebKit (no garantiza reproducción en segundo plano ni las capacidades de una app nativa).
- **Caché o Service Worker antiguo:** si tras una actualización aparece un aviso al cargar el catálogo, pulsa **Recargar sin caché** en el propio banner.

## 4. Distribución de Android TV y Fire TV (D6)

La distribución oficial de la app de TV se mantiene mediante **GitHub Releases y OTA directa** (`latest.json` + APK firmado, actualmente `android-tv-v0.3.2`, `versionCode = 7`).

- **Fire TV (Fire OS):** no dispone de Google Play Store ni Google Play Protect, por lo que la instalación y las actualizaciones OTA directas no muestran ese bloqueo.
- **Google TV / Android TV:** al instalar un APK externo con firma autofirmada y permiso `REQUEST_INSTALL_PACKAGES` (necesario para OTA directa), **Google Play Protect** puede mostrar una advertencia de app desconocida o peligrosa. No pidas a los familiares que desactiven Play Protect de forma global en el dispositivo.

### Procedimiento de descarga, instalación y actualización

1. Descarga el APK firmado y `latest.json` únicamente desde la release oficial de `https://github.com/jesusparrat/bootleague/releases` (etiqueta `android-tv-v*` marcada como `latest`).
2. Si necesitas verificar la integridad antes de instalar manualmente, comprueba el SHA-256 del archivo descargado frente al campo `sha256` de `latest.json`.
3. Instala el APK en el televisor (en Fire TV, mediante la herramienta habitual de sideloading; en Google TV/Android TV, permitiendo la instalación desde esa única fuente cuando el sistema lo pida).
4. Para futuras versiones, abre **Ajustes** en la app de TV y usa la comprobación de actualización OTA: la app descarga solo por HTTPS, verifica SHA-256, `applicationId`, `versionCode` superior y coincidencia de firma antes de lanzar el instalador.
5. Si Play Protect ofrece enviar el APK para análisis, envíalo sin desactivar la protección general del equipo.

## 5. Política del keystore de firma (D7)

**Se conserva el keystore actual que firmó `android-tv-v0.3.2` (`versionCode = 7`). No se genera un keystore nuevo ni se rota la clave de forma rutinaria.**

- **Por qué no rotar por rutina:** `OtaUpdateRepository.signingFingerprintsMatch()` comprueba la compatibilidad de identidad e historial de firma entre el APK instalado y el descargado (para un único firmante exige una intersección no vacía de huellas de certificado; para múltiples firmantes exige igualdad exacta de los conjuntos). Cambiar el certificado por una clave nueva sin una estrategia de migración rompe la continuidad de las actualizaciones OTA, obliga a desinstalar y reinstalar manualmente en cada televisor y puede borrar los datos locales de la aplicación.
- **Cuándo rotar:** únicamente si existe sospecha real de compromiso de la clave o dentro de una migración planificada y documentada.
- **Copia de seguridad cifrada (tarea operativa del propietario):** el propietario debe guardar una copia cifrada del `.jks` y sus credenciales fuera del repositorio (por ejemplo en un gestor de contraseñas o archivo cifrado con respaldo externo) y probar su recuperación. Nunca se suben keystores, contraseñas, tokens, hashes ni material de firma a Git.
- **GitHub Actions:** los cuatro secretos `BOOTLEAGUE_KEYSTORE_BASE64`, `BOOTLEAGUE_STORE_PASSWORD`, `BOOTLEAGUE_KEY_ALIAS` y `BOOTLEAGUE_KEY_PASSWORD` deben corresponder al mismo certificado que firmó `v0.3.2`.

## 6. Checklist operativo pre-familia (pendiente del propietario)

Estas verificaciones requieren acceso al equipo servidor, al panel de Tailscale o a los dispositivos físicos; **no quedan verificadas automáticamente por el repositorio ni por CI**:

1. **Política efectiva y etiquetas de Tailscale:** confirmar que `tag:bootleague` solo está asignado a `msi-jesus`, eliminar cualquier regla `grants`/`acls` aditiva más amplia que afecte a `group:familia` y validar la política efectiva (`tcp:443` solo hacia `msi-jesus`) desde **Access Controls** y con una cuenta de `group:familia`.
2. **Exposición y Funnel ajeno en `:8443`:** ejecutar `tailscale serve status`, `tailscale funnel status` y `docker compose -f compose.yaml -f compose.engine.yaml ps`; revisar `:8443 -> 127.0.0.1:9494` y confirmar que no hay reglas inesperadas en Windows Firewall.
3. **Permisos y backups locales:** comprobar que `/data` (`auth.db`, `catalog.json` y sus copias `.bak`) no se sincroniza ni comparte en carpetas accesibles a terceros.
4. **Respaldo cifrado del keystore:** completar la copia cifrada del `.jks` fuera del repo y verificar que los 4 secretos de GitHub Actions corresponden al certificado vigente.
5. **Desactivar ADB en el Fire TV 4K:** apagar **Depuración ADB** en las opciones de desarrollador cuando terminen las pruebas.
6. **Validación en hardware real:** confirmar arranque con `docker compose -f compose.yaml -f compose.engine.yaml up -d --build` (nunca sin `compose.engine.yaml`, ya que arrancaría `mock-engine`), probar emparejamiento, reproducción y revocación desde iPhone (casa y 4G/5G), móvil Android (PWA) y Fire TV 4K (`v0.3.2`).
