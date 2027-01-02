# Runbook operativo de BootLeague (1 página)

Guía rápida para operar y recuperar BootLeague en el servidor doméstico (Windows + Docker Desktop + Opción A + Gluetun/NordVPN). Sustituye `<REPO>` por la carpeta local del repositorio y `<OPS>` por la carpeta externa de secretos (`$env:USERPROFILE\.bootleague-ops`).

---

## 1. Reinicio del equipo Windows y comprobación de contenedores

1. Abre **Docker Desktop** (espera a que el icono muestre estado en ejecución).
2. Comprueba contenedores, salud interna y borde público (`/health` y `/health/ready` en `127.0.0.1:8080` exigen sesión con `Authorization: Bearer`; el healthcheck interno de Docker ya usa `BOOTLEAGUE_TOKEN` dentro del contenedor):
   ```powershell
   Set-Location "<REPO>"
   docker compose --env-file .env --env-file "<OPS>\.env.public" `
     -f compose.yaml -f compose.engine.yaml -f deploy/public/compose.option-a.yaml -f compose.gluetun.example.yaml ps
   curl.exe -sS -H "Authorization: Bearer <BOOTLEAGUE_TOKEN>" http://127.0.0.1:8080/health/ready
   curl.exe -sS https://<TU_DOMINIO>:8443/health/live
   ```
3. Si algún contenedor no levantó tras el reinicio:
   ```powershell
   docker compose --env-file .env --env-file "<OPS>\.env.public" `
     -f compose.yaml -f compose.engine.yaml -f deploy/public/compose.option-a.yaml -f compose.gluetun.example.yaml up -d
   ```

---

## 2. Cambio de IP pública DIGI y actualización de DuckDNS

La tarea programada actualiza DuckDNS cada 5 minutos. Si cambia tu IP pública y quieres forzarla y verificarla al instante:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File "<OPS>\update-duckdns.ps1"
Get-Content "<OPS>\duckdns.log" -Tail 5
nslookup <TU_DOMINIO>
curl.exe -sS https://ifconfig.me/ip
```

Ambas IPv4 deben coincidir. Comprueba también que el portátil conserva la IP local reservada por DHCP estático en el router (`ipconfig`) y que la regla del router redirige `TCP 8443` a esa IP.

---

## 3. Caída de Gluetun / NordVPN (P2P del motor)

**Regla estricta:** nunca desactives el kill-switch (`FIREWALL=on`) ni arranques el motor sin Gluetun como parche si quieres mantener tu IP doméstica oculta en el swarm P2P.

1. Comprueba estado y logs de Gluetun (sin mostrar credenciales):
   ```powershell
   docker ps --filter name=bootleague-gluetun
   docker logs bootleague-gluetun --tail 40
   ```
2. Recrea **juntos** `gluetun` y `engine` para evitar que `engine` quede en un namespace de red antiguo:
   ```powershell
   Set-Location "<REPO>"
   docker compose --env-file .env --env-file "<OPS>\.env.public" `
     -f compose.yaml -f compose.engine.yaml -f deploy/public/compose.option-a.yaml -f compose.gluetun.example.yaml `
     up -d --force-recreate gluetun engine
   ```
3. Verifica que el tráfico del motor sale por NordVPN (IP distinta a casa) y que el gateway lo alcanza:
   ```powershell
   docker exec bootleague-gluetun wget -qO- https://ifconfig.me/ip
   docker exec bootleague-gateway-1 node -e "fetch('http://gluetun:6878/webui/api/service?method=get_version').then(r=>r.text()).then(t=>console.log(t.slice(0,120)))"
   ```

---

## 4. Revocación urgente de un móvil o tele perdidos

1. Entra en tu **panel privado de administración** por Tailscale (nunca disponible en el dominio público).
2. Abre **Ajustes -> Dispositivos** (para cortar un solo aparato) o **Cuentas e invitaciones** (para cortar toda una cuenta familiar).
3. Pulsa **Revocar**. El gateway invalida en el acto Bearer, cookies `bootleague_session` y `bootleague_hls`, aborta los streams HLS en curso y libera sus slots.
4. Si quieres borrar el rastro histórico una vez revocado, despliega **Revocados / Revocadas** y pulsa **Purgar**.

---

## 5. Copia de seguridad cifrada y restauración verificada

Todos los backups se cifran con **AES-256-GCM + Scrypt** con passphrase interactiva (nunca en argumentos ni dentro del repositorio). Usa siempre una **passphrase larga y aleatoria** (recomendado: 4-6 palabras aleatorias o >= 20 caracteres generados en tu gestor de contraseñas) y guárdala fuera del servidor. Guarda los backups en una carpeta externa (por ejemplo `<OPS>\backups` y una copia offline en tarjeta SD/USB).

- **Crear copia cifrada** (detiene `gateway` unos segundos para consistencia conjunta de `auth.db` con `VACUUM INTO`, `catalog.json`, `m3u-sources.json` y `caddy_data`, verifica integridad y reanuda `gateway`):
  ```powershell
  node scripts/backup-ops.mjs backup --docker --output "<OPS>\backups\bootleague-YYYYMMDD.blbak"
  ```
- **Verificar una copia sin tocar producción:**
  ```powershell
  node scripts/backup-ops.mjs verify --input "<OPS>\backups\bootleague-YYYYMMDD.blbak"
  ```
- **Restaurar una copia (con copia previa automática para rollback):**
  1. Detén `gateway` primero: `docker stop bootleague-gateway-1`
  2. Ejecuta la restauración (por defecto restaura `auth.db`, `catalog.json` y `m3u-sources.json`):
     ```powershell
     node scripts/backup-ops.mjs restore --docker `
       --input "<OPS>\backups\bootleague-YYYYMMDD.blbak" `
       --rollback-dir "<OPS>\rollbacks"
     ```
  3. Reanuda `gateway`: `docker start bootleague-gateway-1`
  4. **Advertencia sobre `caddy_data`:** no añadas `--include-caddy-data` al restaurar una copia antigua sin valorar primero la vigencia de los certificados y claves privadas TLS que contiene. Si el certificado actual funciona o Caddy puede emitir uno nuevo por ACME DNS-01, deja `caddy_data` intacto.

---

## 6. Comprobación final de salud y reproducción de prueba

1. Verifica `/health/ready` en local (`127.0.0.1:8080` con cabecera `Authorization: Bearer`) y `/health/live` en el dominio público (`https://<TU_DOMINIO>:8443/health/live`).
2. Comprueba que `https://<TU_DOMINIO>:8443/robots.txt` devuelve `Disallow: /` y que la portada sin sesión no expone información interna.
3. Abre la PWA desde un móvil en 4G/5G (sin Tailscale) o la app Android TV, inicia un canal del catálogo durante 30 segundos y confirma en el panel privado que la sesión abre y se cierra limpiamente al salir. Al cerrar sesión desde Ajustes, el dispositivo queda revocado en el servidor.
