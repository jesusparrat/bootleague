# Acceso fuera de casa y guía para familia

BootLeague mantiene el gateway cerrado a Internet: Compose solo publica en `127.0.0.1:8080`, el motor nunca expone puertos y no se activa `tailscale funnel`. Esta guía recoge cómo dar acceso seguro a cualquier dispositivo fuera de tu red (móvil en 4G/5G o televisor/portátil en otra casa) y los pasos previos antes de repartir el APK.

## 1. Cómo dar acceso fuera de tu red (Tailscale)

### Opción A (recomendada): invitar a tu tailnet con ACL estricta

1. En el panel de administración de Tailscale, invita a la cuenta del familiar como usuario de tu tailnet.
2. En **Access Controls**, limita su grupo para que solo pueda llegar al puerto `443` del equipo donde corre BootLeague (sin acceso al resto de tu red ni a otros puertos del equipo):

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

3. Etiqueta el equipo servidor (por ejemplo `msi-jesus`) con `tag:bootleague` y verifica que `tailscale serve --bg 8080` está activo y `BOOTLEAGUE_SECURE_COOKIE=true` figura en `.env`.

### Opción B: compartir solo el nodo (`Share`)

Si el familiar ya tiene su propia tailnet, puedes compartirle únicamente la máquina servidor desde el panel de Tailscale (**Share**). Ambos deben tener **MagicDNS** activo para resolver `https://<equipo>.<tailnet>.ts.net` con el certificado HTTPS de `tailscale serve`.

## 2. Emparejar dispositivos nuevos sin dar la clave maestra

Nunca hace falta compartir `BOOTLEAGUE_TOKEN`:

1. En tu dispositivo con rol `admin`, abre **Emparejar** y genera un código de 6 dígitos (caduca en 5 minutos y es de un solo uso) o copia el enlace directo con `?pair=XXXXXX`.
2. El dispositivo nuevo entra como **`lector`**: puede ver el catálogo, la Agenda y reproducir directos, pero no puede borrar canales, importar listas ni comprobar el catálogo.
3. Si pierden un móvil o quieres cortar el acceso, entra en **Ajustes -> Dispositivos** y revoca ese dispositivo concreto en un clic.
4. En tu propio iPhone o móvil principal, puedes cambiar su rol a **`admin`** desde **Ajustes -> Dispositivos** si quieres gestionar canales o lanzar `Comprobar disponibilidad del catálogo` desde el teléfono.

## 3. Checklist para iPhone y Safari fuera de casa

Si el servidor funciona en casa pero falla desde datos móviles o una Wi-Fi ajena:

1. **Tailscale conectado:** abre la app de Tailscale en el iPhone y comprueba que el interruptor está activo.
2. **Retransmisión privada de iCloud:** Safari enruta el tráfico a través de los relays de Apple cuando está activa y no puede resolver `*.ts.net`. Desactívala en **Ajustes de iOS -> tu nombre -> iCloud -> Retransmisión privada** (o en los ajustes de la red Wi-Fi/móvil). Como prueba rápida, abre `https://<equipo>.<tailnet>.ts.net/health` en Chrome o en Safari sin Retransmisión privada.
3. **Caché o Service Worker antiguo:** si tras una actualización sale un aviso de error al cargar el catálogo, pulsa **Recargar sin caché** en el propio banner de aviso de la PWA.
4. **Uso cómodo en móvil:** en Safari, pulsa **Compartir -> Añadir a pantalla de inicio** para abrir BootLeague como app a pantalla completa.

## 4. Checklist pre-familia antes de compartir el APK de Android TV

1. **Rotar el keystore de firma:** genera un keystore nuevo de producción en tu equipo local (nunca dentro del repo), actualiza los 4 secretos `BOOTLEAGUE_KEYSTORE_*` en GitHub Actions y publica una release firmada nueva antes de instalar en televisores ajenos (un cambio de certificado exige desinstalar la versión anterior una vez).
2. **Desactivar ADB en el Fire TV 4K:** una vez validada la actualización OTA, apaga **Depuración ADB** en las opciones de desarrollador del Fire TV.
3. **Comprobar arranque del motor real:** arranca siempre con `docker compose -f compose.yaml -f compose.engine.yaml up -d --build` (sin el segundo archivo arranca `mock-engine`).
