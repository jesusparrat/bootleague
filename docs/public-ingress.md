# Public and admin ingress separation (Phase 1)

This document describes the dual-listener ingress boundary introduced in Phase 1 (`packages/gateway`) and the deployment constraints required before exposing BootLeague to family devices.

## Rollout status and Phase 5 deployment

Phases 1, 2 and 3 are now implemented in `main`:
- **Phase 1:** dual-listener separation (`admin` vs `public`), strict allowlist, `TRUSTED_PROXY_IPS` CIDR floors, bounded rate limiters.
- **Phase 2:** `accounts`, single-use 72 h `#invite=` links with manual `POST` redemption, fail-closed invite rate limits, 30-day `HttpOnly; Secure; SameSite=Lax` PWA cookie + CSRF, per-account limits, and per-viewer `AbortController` cascade revocation.
- **Phase 3:** TV Device Flow (8-char unambiguous Base32 code, 10-min expiry, polling with interval and fail-closed limits, PWA "Vincular TV" dialog, Android TV/Fire TV client support).

By default, `PUBLIC_PORT` remains unset in `compose.yaml` and no second listener is started until you explicitly enable one of the optional Phase 5 deployment overlays documented in [docs/public-exposure.md](./public-exposure.md).

## Process isolation boundary

Both listeners (`admin` and `public`) run inside the **same Node.js process** and share in-memory state (`SessionManager`, `HealthTracker`, rate limiters) and SQLite (`AuthStore`).

- This separates **network surface, routing allowlist and authorization**, not OS processes.
- A remote code execution (RCE) vulnerability in a public route would compromise the entire process, including the administrative context.
- This is an intentional Phase 1 trade-off to keep session fan-out and SQLite locking simple; do not treat the dual listener as an OS-level sandbox.

## Listener contracts

### Private / admin listener (`HOST`, `PORT`)

- Default `127.0.0.1:8080` (`compose.yaml` binds `0.0.0.0:8080` inside Docker and publishes only `127.0.0.1:8080:8080` on the host for `tailscale serve`).
- Keeps full administrative API, `BOOTLEAGUE_TOKEN`, device management, catalog mutations, M3U sources, `/health`, `/health/ready`, `GET /v1/capabilities` (`manualLogin: true`, `legacyPairing: false`) and configured CORS origins.
- **Retired 6-digit legacy pairing:** `POST /v1/pairing` and `POST /v1/pairing/redeem` return `410 Gone` (`legacy_pairing_retired`) on the private listener and `404` on the public listener. Existing legacy devices with `account_id = NULL` already stored in `auth.db` continue working on the **private listener** until manually revoked, are always rejected (`401`) on the **public listener**, and are **never** automatically migrated to an account.

### Public listener (`PUBLIC_HOST`, `PUBLIC_PORT`)

- Disabled unless `PUBLIC_PORT` is set to an integer in `1..65535` strictly different from `PORT`.
- Uses a strict **positive allowlist** of `(method, path)`:
  - `GET /health/live` (returns `200 {"status":"live"}` without probing AceStream).
  - `GET /v1/capabilities` (unauthenticated, `Cache-Control: no-store`, no secrets: returns `{ ingress: "public", inviteRedeem: true, deviceFlow: true, manualLogin: false, legacyPairing: false }`).
  - Unauthenticated onboarding/session routes (strictly rate-limited fail-closed): `POST /v1/invites/redeem`, `POST /v1/device-flow/start`, `POST /v1/device-flow/poll`, `POST /v1/auth/logout`.
  - Authenticated account-bound `lector` routes: `GET /v1/me`, `GET /v1/stats`, `GET /v1/catalog`, `GET /v1/events`, `GET /v1/logo`, `POST /v1/device-flow/approve`, `POST /v1/sessions`, `GET /v1/sessions/:id/stat`, `DELETE /v1/sessions/:id/viewers/:playbackId`, `POST /v1/sources/:id/health`, `GET /v1/hls/:id/index.m3u8`, `GET /v1/hls/:id/media`, `DELETE /v1/hls/auth`.
  - Static PWA assets via `GET` when `WEB_ROOT` is configured (never `/v1`, `/v1/*`, `/health`, `/health/*`).
- Any malformed path containing `..`, `//`, `\`, NUL (`\0` / `%00`), `%2e`, `%2f`, `%5c`, or `%25` (double encoding) in the raw pathname (before `?` and `#`) returns `404` before consulting the allowlist.
- **No CORS on public ingress:** the public listener serves same-origin PWA requests and native APK clients only. `OPTIONS` returns `404` and no response emits `Access-Control-*` headers.
- `HEAD` returns `404` on all public routes.
- **Admin/master and legacy accountless credentials rejected:** `BOOTLEAGUE_TOKEN`, any device with role `admin`, and any legacy `lector` device with `account_id = NULL` (via Bearer, `bootleague_session` cookie, or `bootleague_hls` cookie, including `/v1/hls/:id/index.m3u8` and `/v1/hls/:id/media`) are rejected with `401` (identical to an invalid token), do not update `last_seen_at`, and clear cookies with `Secure`.
- Cookies set or cleared by the public listener **always** carry `Secure`, regardless of `BOOTLEAGUE_SECURE_COOKIE` or `X-Forwarded-Proto`.

## Rate limiting and auth semantics

- Client IP is resolved after validating `socket.remoteAddress` against `TRUSTED_PROXY_IPS` (explicit IPs or CIDRs with minimum prefix length `/8` for IPv4, `/32` for IPv6, and `/104` for IPv4-mapped IPv6; `*`, `0/0`, `0.0.0.0/0`, `::/0`, `::ffff:0:0/96` and overly broad subnets such as IPv4 `< /8` or IPv6 `< /32` are rejected at startup). If the peer is not trusted, `X-Forwarded-For` and `X-Forwarded-Proto` are ignored. When trusted, `X-Forwarded-For` is walked right-to-left skipping trusted proxy hops and falling back to `socket.remoteAddress` on malformed entries.
- **`unauth` bucket (`PUBLIC_UNAUTH_RATE_LIMIT`, default 30/min):**
  - Keyed by exact IPv4 address or normalized IPv6 `/64` prefix.
  - **Limits noise and unauthenticated DoS, not brute force.** Brute-force resistance for device tokens relies on 256-bit random tokens stored as SHA-256 hashes with constant-time comparison (`authStore.ts`).
  - Never blocks requests carrying a valid `lector` credential from the same shared NAT IP. Requests with no credentials consume `unauth` before touching SQLite; requests carrying invalid/revoked/admin credentials resolve auth first (incurring one indexed lookup) and then consume `unauth`. A bounded negative cache may be considered later if unauthenticated auth-lookup load becomes a concern.
  - **Phase 2/3 requirement:** short credentials (such as the 40-bit TV pairing code) must use a closed-on-exhaustion rate limit that also blocks valid attempts once exhausted, combined with a short TTL (5-10 minutes).
- **`api` (`PUBLIC_API_RATE_LIMIT`, default 300/min) and `hls` (`PUBLIC_HLS_RATE_LIMIT`, default 1200/min) buckets:**
  - Keyed by authenticated `deviceId` so multiple family devices behind one shared NAT IP do not throttle each other.
  - Revoking a device (`DELETE /v1/devices/:id`) immediately deletes its `api` and `hls` rate-limit buckets.
- **Bounded memory (`10,000` keys per limiter):** when full after pruning expired entries, active buckets are never evicted; new keys receive `429` with `Retry-After` until active entries expire.

## Shutdown and startup rollback

- `startGatewayServers()` starts the private listener first, then the public listener. If the public bind fails (e.g., `EADDRINUSE`), it runs `shutdown()` to close the private listener and release all resources before exiting non-zero.
- `shutdown()` stops accepting new connections on both listeners first, aborts all in-flight HLS upstream fetches and destroys active HLS client responses within a bounded shutdown timeout, then disposes sessions, M3U sources, health tracker and SQLite once.

## Phase 5 deployment topologies (connectivity and `TRUSTED_PROXY_IPS`)

`compose.yaml` does **not** publish any new host port. Both Phase 5 topologies work with zero gateway code changes:

### Option A: DIGI Conexion Plus + Caddy in Docker at home

- DIGI Conexion Plus (+1 EUR/month) provides a dynamic public IPv4 address, but the DIGI router reserves external ports `443`, `80`, `21` and `7547` for ISP management.
- Forward external TCP port **`8443`** on the router to Caddy (`https://<domain>:8443`), obtain TLS certificates via **ACME DNS-01** (port 80 is unavailable), and run a lightweight DDNS updater for IP changes.
- Known limitation: some corporate/hotel networks block non-standard ports like `8443`. If that becomes an issue, migrating to Option B (standard port `443`) requires zero application code changes.
- In the Phase 5 Compose override (`deploy/public/compose.option-a.yaml`), attach Caddy and `gateway` to the dedicated internal `public_edge` bridge network (`172.30.0.0/24`), set `PUBLIC_HOST=0.0.0.0` and `PUBLIC_PORT=8081` on `gateway` **without adding a `ports:` entry**, and have Caddy reverse-proxy to `http://gateway:8081` (overwriting `X-Forwarded-For`).
- Pin Caddy's static IP on `public_edge` (`172.30.0.10/32` by default) and configure `TRUSTED_PROXY_IPS=172.30.0.10/32`.

### Option B: European VPS (Hetzner CPX02) + Caddy + Tailscale

- In a Phase 5 Compose override, publish the public listener on host loopback only (`"127.0.0.1:8081:8081"`, with `PUBLIC_HOST=0.0.0.0` and `PUBLIC_PORT=8081`). Never bind Docker directly to the host's `100.x.y.z` Tailscale IP, which can fail on boot in Docker Desktop on Windows if Tailscale starts after Docker.
- Expose loopback `8081` to the tailnet with `tailscale serve --tcp 8081 tcp://127.0.0.1:8081` and a Tailscale ACL restricting port `8081` exclusively to `tag:vps` (keeping the admin port `443`/`8080` restricted to the owner).
- **Explicit Docker Desktop trust-boundary caveat:** inside Docker Desktop (Windows/WSL2), `gateway` does **not** observe `127.0.0.1` or the VPS Tailscale IP as `socket.remoteAddress`; it observes the internal Docker Desktop host-gateway IP. Before setting `TRUSTED_PROXY_IPS`, measure the exact `remoteAddress` inside the container and note that trusting the Docker Desktop host-gateway IP also trusts any local host process able to connect to `127.0.0.1:8081`. Security of that hop therefore depends on host network isolation in addition to Tailscale ACLs.
