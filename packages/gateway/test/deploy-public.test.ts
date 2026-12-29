import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

async function readRepoFile(relPath: string): Promise<string> {
  return readFile(path.join(REPO_ROOT, relPath), "utf8");
}

describe("Fase 5: guardias de despliegue público (Caddy, Compose overlays y documentación)", () => {
  it("compose.yaml base mantiene PUBLIC_PORT desactivado y no publica el puerto 8081 por defecto", async () => {
    const compose = await readRepoFile("compose.yaml");
    assert.match(compose, /127\.0\.0\.1:8080:8080/);
    assert.doesNotMatch(compose, /:8081\b/);
    assert.match(compose, /PUBLIC_PORT:\s*\$\{PUBLIC_PORT:-\}/);
    assert.match(compose, /MAX_VIEWERS_PER_SESSION:\s*\$\{MAX_VIEWERS_PER_SESSION:-10\}/);
    assert.match(compose, /MAX_HLS_STREAMS_PER_DEVICE:\s*\$\{MAX_HLS_STREAMS_PER_DEVICE:-8\}/);
    assert.match(compose, /MAX_HLS_STREAMS_GLOBAL:\s*\$\{MAX_HLS_STREAMS_GLOBAL:-50\}/);
    assert.match(compose, /INVITE_IP_RATE_LIMIT:\s*\$\{INVITE_IP_RATE_LIMIT:-20\}/);
  });

  it("los Caddyfiles de Opcion A y B apuntan solo al puerto 8081, usan ACME DNS-01, redirigen /tv y NO cachean HLS", async () => {
    const caddyA = await readRepoFile("deploy/public/Caddyfile.option-a");
    const caddyB = await readRepoFile("deploy/public/Caddyfile.option-b");

    for (const [name, content] of [["option-a", caddyA], ["option-b", caddyB]] as const) {
      assert.match(content, /\bdns\s+\{\$CADDY_DNS_PROVIDER/, `${name} debe usar ACME DNS-01`);
      assert.match(content, /flush_interval\s+-1/, `${name} debe desactivar buffering HLS`);
      assert.match(content, /header_up\s+X-Forwarded-For\s+\{remote_host\}/, `${name} debe sobrescribir X-Forwarded-For`);
      assert.match(content, /header_up\s+X-Forwarded-Proto\s+https/, `${name} debe fijar X-Forwarded-Proto https`);
      assert.match(content, /header_up\s+X-Forwarded-Host\s+\{hostport\}/, `${name} debe conservar puerto con {hostport}`);
      assert.doesNotMatch(content, /header_up\s+X-Forwarded-Host\s+\{host\}\s*$/m, `${name} no debe usar {host} sin puerto`);
      assert.match(content, /protocols\s+h1\s+h2\b/, `${name} debe limitar protocolos a h1 y h2 sin HTTP/3`);
      assert.match(content, /read_header\s+10s\b/, `${name} debe fijar read_header 10s`);
      assert.match(content, /read_body\s+30s\b/, `${name} debe fijar read_body 30s`);
      assert.match(content, /idle\s+2m\b/, `${name} debe fijar idle 2m`);
      assert.doesNotMatch(content, /^\s*write\s+\d/m, `${name} no debe fijar write global corto`);
      assert.match(content, /redir\s+@tv_apk\b.*302/, `${name} debe redirigir /tv con 302`);
      assert.doesNotMatch(content, /\bcache\s*\{/, `${name} no debe activar caché HLS en Caddy`);
      assert.doesNotMatch(content, /:8080\b/, `${name} nunca debe apuntar al puerto admin 8080`);
      assert.doesNotMatch(content, /:6878\b/, `${name} nunca debe apuntar al motor AceStream 6878`);
      assert.equal(content.includes("\u2014"), false, `${name} no debe contener U+2014`);
    }

    assert.match(caddyA, /:8443\s*\{/);
    assert.match(caddyA, /auto_https\s+disable_redirects/);
    assert.match(caddyA, /reverse_proxy\s+http:\/\/gateway:8081/);
    assert.match(caddyB, /auto_https\s+disable_redirects/);
    assert.match(caddyB, /reverse_proxy\s+\{\$BOOTLEAGUE_ORIGIN_UPSTREAM\}/);
  });

  it("los overlays Compose de Opcion A y B (casa y VPS) no exponen 8081 en 0.0.0.0 ni 8080/6878 al exterior", async () => {
    const overlayA = await readRepoFile("deploy/public/compose.option-a.yaml");
    const overlayB = await readRepoFile("deploy/public/compose.option-b.yaml");
    const overlayBVps = await readRepoFile("deploy/public/compose.option-b-vps.yaml");

    assert.match(overlayA, /"8443:8443\/tcp"/);
    assert.doesNotMatch(overlayA, /8081:8081/);
    assert.match(overlayA, /PUBLIC_ORIGIN:\s*https:\/\/\$\{BOOTLEAGUE_PUBLIC_DOMAIN[^}]*\}:8443/);
    assert.match(overlayA, /TRUSTED_PROXY_IPS:\s*\$\{TRUSTED_PROXY_IPS:-172\.30\.0\.10\/32\}/);

    assert.match(overlayB, /"127\.0\.0\.1:8081:8081"/);
    assert.doesNotMatch(overlayB, /"8081:8081"/);
    assert.doesNotMatch(overlayB, /0\.0\.0\.0:8081:8081/);
    assert.match(overlayB, /PUBLIC_ORIGIN:\s*\$\{PUBLIC_ORIGIN:-\}/);

    assert.match(overlayBVps, /network_mode:\s*host/);
    assert.match(overlayBVps, /Caddyfile\.option-b:\/etc\/caddy\/Caddyfile:ro/);
    assert.match(overlayBVps, /caddy_data:\/data/);
    assert.match(overlayBVps, /caddy_config:\/config/);
    assert.match(overlayBVps, /BOOTLEAGUE_ORIGIN_UPSTREAM:/);
    assert.match(overlayBVps, /restart:\s*unless-stopped/);
    assert.doesNotMatch(overlayBVps, /:8080\b/);
    assert.doesNotMatch(overlayBVps, /:6878\b/);
    assert.equal(overlayBVps.includes("\u2014"), false);
  });

  it("la documentacion de Fase 5 cubre ambas opciones, receta VPS, SSH solo por Tailscale, rollback, Fire TV y Google TV sin U+2014", async () => {
    const exposure = await readRepoFile("docs/public-exposure.md");
    const family = await readRepoFile("docs/family-access.md");
    const ingress = await readRepoFile("docs/public-ingress.md");
    const envExample = await readRepoFile("deploy/public/.env.public.example");

    assert.match(exposure, /Opción A.*8443/s);
    assert.match(exposure, /Opción B.*Hetzner CPX02/s);
    assert.match(exposure, /compose\.option-b-vps\.yaml/);
    assert.match(exposure, /network_mode:\s*host/);
    assert.match(exposure, /ACME.*DNS-01/s);
    assert.match(exposure, /DDNS/);
    assert.match(exposure, /Caddy.*no incluye rate limiting/i);
    assert.match(exposure, /SSH solo por Tailscale/i);
    assert.match(exposure, /vuelta atrás/i);
    assert.match(exposure, /Checklist previa a invitar a la familia/i);
    assert.match(exposure, /No se implementa Fase 4/i);
    assert.match(exposure, /No se implementa caché de segmentos HLS en Caddy/i);
    assert.match(exposure, /github\.com\/caddy-dns\/duckdns@v0\.4\.0/);
    assert.match(exposure, /CADDY_DNS_PROVIDER=duckdns/);
    assert.match(exposure, /PUBLIC_ORIGIN/);
    assert.match(exposure, /MAX_HLS_STREAMS_PER_DEVICE/);
    assert.match(exposure, /MAX_HLS_STREAMS_GLOBAL/);
    assert.match(exposure, /protocols h1 h2/);
    assert.match(exposure, /headersTimeout/);
    assert.match(exposure, /requestTimeout/);
    assert.doesNotMatch(exposure, /msi-jesus/i);

    assert.match(envExample, /github\.com\/caddy-dns\/duckdns@v0\.4\.0/);
    assert.match(envExample, /CADDY_DNS_PROVIDER=duckdns/);
    assert.match(envExample, /PUBLIC_ORIGIN=/);

    assert.match(family, /Downloader/);
    assert.match(family, /\/tv/);
    assert.match(family, /Google Play Protect/);
    assert.doesNotMatch(family, /msi-jesus/i);

    assert.match(ingress, /POST \/v1\/device-flow\/start/);
    assert.match(ingress, /POST \/v1\/device-flow\/poll/);
    assert.match(ingress, /POST \/v1\/device-flow\/approve/);
    assert.match(ingress, /public_edge/);

    assert.equal(envExample.endsWith("\n"), true);
    for (const [name, text] of [
      ["docs/public-exposure.md", exposure],
      ["docs/family-access.md", family],
      ["docs/public-ingress.md", ingress],
      ["deploy/public/.env.public.example", envExample],
    ] as const) {
      assert.equal(text.includes("\u2014"), false, `${name} no debe contener U+2014`);
    }
  });
});
