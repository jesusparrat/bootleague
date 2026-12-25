/**
 * Humo ligero contra un despliegue vivo de BootLeague (una sesión a la vez).
 * No persiste IDs Acestream ni tokens en disco.
 */
import { pathToFileURL } from "node:url";

const ACE_HEX = /[a-fA-F0-9]{40}/g;

export function parseArgs(argv) {
  const out = {
    baseUrl: process.env.BOOTLEAGUE_URL ?? "http://127.0.0.1:8080",
    token: process.env.BOOTLEAGUE_TOKEN ?? "",
    limit: 3,
    channels: null,
    minOk: 1,
    timeoutMs: 12_000,
    attempts: 2,
    reportHealth: false,
    allSources: false,
    json: false,
  };
  for (let i = 2; i < argv.length; i += 1) {
    const flag = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`Falta valor para ${flag}`);
      i += 1;
      return argv[i];
    };
    switch (flag) {
      case "--base-url":
        out.baseUrl = next().replace(/\/$/, "");
        break;
      case "--token":
        out.token = next();
        break;
      case "--limit":
        out.limit = parsePositiveInt(next(), "limit");
        break;
      case "--channels":
        out.channels = next()
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
        break;
      case "--min-ok":
        out.minOk = parsePositiveInt(next(), "min-ok");
        break;
      case "--timeout-ms":
        out.timeoutMs = parsePositiveInt(next(), "timeout-ms");
        break;
      case "--attempts":
        out.attempts = parsePositiveInt(next(), "attempts");
        break;
      case "--report-health":
        out.reportHealth = true;
        break;
      case "--all-sources":
        out.allSources = true;
        break;
      case "--json":
        out.json = true;
        break;
      case "--help":
      case "-h":
        printHelp();
        process.exit(0);
        break;
      default:
        throw new Error(`Flag desconocido: ${flag}`);
    }
  }
  return out;
}

function parsePositiveInt(raw, label) {
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n < 1) throw new Error(`${label} debe ser un entero positivo`);
  return n;
}

export function maskSecrets(input) {
  const text = typeof input === "string" ? input : String(input);
  return text
    .replace(ACE_HEX, "<aceId>")
    .replace(/bootleague_hls=[^\s;]*/gi, "bootleague_hls=<masked>")
    .replace(/token=[^\s&"']+/gi, "token=<masked>")
    .replace(/Bearer\s+\S+/gi, "Bearer <masked>");
}

function log(...parts) {
  const line = parts.map((p) => maskSecrets(typeof p === "string" ? p : JSON.stringify(p))).join(" ");
  console.log(line);
}

function logErr(...parts) {
  const line = parts.map((p) => maskSecrets(typeof p === "string" ? p : JSON.stringify(p))).join(" ");
  console.error(line);
}

/**
 * @param {{ channels: { id: string; name: string }[]; sources: { id: string; channelId: string; acestreamId: string; label: string | null; priority: number }[] }} catalog
 * @param {{ limit: number; channelFilters: string[] | null; allSources?: boolean }} opts
 */
export function pickTargets(catalog, opts) {
  const channelById = new Map(catalog.channels.map((c) => [c.id, c]));
  const sourcesByChannel = new Map();
  for (const source of catalog.sources) {
    if (!channelById.has(source.channelId) || !source.acestreamId) continue;
    const list = sourcesByChannel.get(source.channelId) ?? [];
    list.push(source);
    sourcesByChannel.set(source.channelId, list);
  }

  const filters = opts.channelFilters?.map((f) => f.toLowerCase()) ?? null;
  const orderedChannels = catalog.channels.filter((ch) => (sourcesByChannel.get(ch.id)?.length ?? 0) > 0);

  const rank = (ch) => {
    if (!filters?.length) return 0;
    const name = ch.name.toLowerCase();
    return filters.some((f) => name.includes(f)) ? 0 : 1;
  };

  const sorted = [...orderedChannels].sort((a, b) => {
    const dr = rank(a) - rank(b);
    if (dr !== 0) return dr;
    return 0;
  });

  const targets = [];
  for (const channel of sorted) {
    const sources = [...(sourcesByChannel.get(channel.id) ?? [])].sort((a, b) => {
      if (a.priority !== b.priority) return a.priority - b.priority;
      return a.id.localeCompare(b.id);
    });
    if (!sources.length) continue;
    const picked = opts.allSources ? sources : [sources[0]];
    for (const source of picked) {
      targets.push({ channel, source });
      if (targets.length >= opts.limit) return targets;
    }
  }
  return targets;
}

/**
 * @param {string} playlist
 * @param {string} manifestUrl absolute or path-only manifest URL
 */
export function firstSegmentUrl(playlist, manifestUrl) {
  const base = manifestUrl.startsWith("http") ? manifestUrl : `http://local${manifestUrl}`;
  const lines = playlist.split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    return new URL(trimmed, base).toString().replace(/^http:\/\/local/, "");
  }
  return null;
}

/** @param {Uint8Array} bytes */
export function hasTsSyncByte(bytes) {
  return bytes.length > 0 && bytes[0] === 0x47;
}

/** Contrato de `view()` en sessions.ts: manifestUrl derivado de sessionId. */
export function validatePublicSession(session) {
  const sessionId = session?.sessionId;
  const playbackId = session?.playbackId;
  const manifestUrl = session?.manifestUrl;
  if (typeof sessionId !== "string" || typeof playbackId !== "string" || typeof manifestUrl !== "string") {
    return { ok: false, reason: "respuesta 201 incompleta", sessionId: null, playbackId: null, manifestPath: null };
  }
  const expected = `/v1/hls/${sessionId}/index.m3u8`;
  if (manifestUrl !== expected) {
    return {
      ok: false,
      reason: "manifestUrl no coincide con sessionId",
      sessionId,
      playbackId,
      manifestPath: manifestUrl,
    };
  }
  return { ok: true, sessionId, playbackId, manifestPath: manifestUrl };
}

export function describeStatLine(statBody) {
  if (!statBody || typeof statBody !== "object") return "-";
  const parts = [];
  if (statBody.statError) parts.push(String(statBody.statError));
  if (statBody.stat && typeof statBody.stat === "object") {
    const { status, peers, progress, speedDown } = statBody.stat;
    parts.push(`status=${status} peers=${peers} progress=${progress} speedDown=${speedDown}`);
  }
  return parts.length ? parts.join(" ") : "-";
}

function authHeaders(token) {
  const h = { "content-type": "application/json" };
  if (token) h.authorization = `Bearer ${token}`;
  return h;
}

function sessionPostHeaders(baseUrl, token) {
  const h = authHeaders(token);
  if (baseUrl.startsWith("https://")) h["x-forwarded-proto"] = "https";
  return h;
}

function parseHlsCookie(setCookie, baseUrl) {
  const issues = [];
  if (!setCookie.includes("bootleague_hls=")) issues.push("sin bootleague_hls");
  if (!/;\s*HttpOnly/i.test(setCookie) && !setCookie.includes("HttpOnly")) issues.push("sin HttpOnly");
  if (baseUrl.startsWith("https://") && !/;\s*Secure/i.test(setCookie) && !setCookie.includes("Secure")) {
    issues.push("sin Secure");
  }
  const pair = setCookie.split(";")[0]?.trim() ?? "";
  return { pair, issues };
}

async function fetchWithTimeout(url, init, timeoutMs, fetchImpl = fetch) {
  return fetchImpl(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
}

async function readHealth(baseUrl, timeoutMs, quiet = false) {
  const res = await fetchWithTimeout(`${baseUrl}/health`, {}, timeoutMs);
  const body = await res.json().catch(() => ({}));
  if (res.status !== 200) throw new Error(`/health respondió ${res.status}`);
  const engine = body.engine ?? {};
  const version = engine.version ?? engine.build ?? "(sin versión)";
  const status = body.status ?? "?";
  if (!quiet) log(`health: ${status}, motor: ${version}`);
  return body;
}

async function readCatalog(baseUrl, token, timeoutMs) {
  const res = await fetchWithTimeout(`${baseUrl}/v1/catalog`, { headers: authHeaders(token) }, timeoutMs);
  if (!res.ok) {
    const t = await res.text();
    throw new Error(`GET /v1/catalog ${res.status}: ${maskSecrets(t)}`);
  }
  return res.json();
}

async function tryManifestAndStat(baseUrl, token, sessionId, manifestPath, hlsCookie, timeoutMs, attempts) {
  let last = {
    manifestStatus: null,
    reason: "",
    ms: 0,
    statLine: "-",
    playlist: "",
    ok: false,
  };
  const manifestUrl = manifestPath.startsWith("http") ? manifestPath : `${baseUrl}${manifestPath}`;
  const cookieHeader = hlsCookie ? { cookie: hlsCookie } : {};

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const started = Date.now();
    let manifestStatus = null;
    let reason = "";
    let playlist = "";
    try {
      const manRes = await fetchWithTimeout(manifestUrl, { headers: cookieHeader }, timeoutMs);
      manifestStatus = manRes.status;
      reason = manRes.headers.get("x-bootleague-upstream-reason") ?? "";
      if (manRes.status === 503 && attempt < attempts) {
        await new Promise((r) => setTimeout(r, 2000));
        continue;
      }
      if (manRes.ok) playlist = await manRes.text();
    } catch (err) {
      reason = err instanceof Error ? err.message : String(err);
    }

    let statLine = "-";
    try {
      const statRes = await fetchWithTimeout(
        `${baseUrl}/v1/sessions/${sessionId}/stat`,
        { headers: authHeaders(token) },
        timeoutMs,
      );
      if (statRes.ok) {
        const statBody = await statRes.json();
        statLine = describeStatLine(statBody);
      } else {
        statLine = `http_${statRes.status}`;
      }
    } catch {
      statLine = "stat_fetch_failed";
    }

    const ms = Date.now() - started;
    const ok =
      manifestStatus === 200
      && playlist.includes("#EXTM3U")
      && firstSegmentUrl(playlist, manifestUrl) !== null;

    last = { manifestStatus, reason, ms, statLine, playlist, ok };
    if (ok || attempt === attempts) break;
    if (manifestStatus === 503) await new Promise((r) => setTimeout(r, 2000));
  }
  return last;
}

async function probeSegment(segmentUrl, hlsCookie, timeoutMs) {
  const res = await fetchWithTimeout(segmentUrl, { headers: { cookie: hlsCookie } }, timeoutMs);
  const buf = new Uint8Array(await res.arrayBuffer());
  return {
    status: res.status,
    bytes: buf.byteLength,
    tsOk: hasTsSyncByte(buf),
  };
}

async function releaseSession(baseUrl, token, sessionId, playbackId, timeoutMs, fetchImpl = fetch) {
  try {
    const res = await fetchWithTimeout(
      `${baseUrl}/v1/sessions/${sessionId}/viewers/${playbackId}`,
      { method: "DELETE", headers: authHeaders(token) },
      timeoutMs,
      fetchImpl,
    );
    return res.status;
  } catch {
    return 0;
  }
}

async function clearHlsAuth(baseUrl, token, timeoutMs, fetchImpl = fetch) {
  try {
    const res = await fetchWithTimeout(
      `${baseUrl}/v1/hls/auth`,
      { method: "DELETE", headers: authHeaders(token) },
      timeoutMs,
      fetchImpl,
    );
    return res.status;
  } catch {
    return 0;
  }
}

/** Cierra sesión P2P y limpia cookie HLS (`DELETE /v1/hls/auth`). */
export async function teardownSmokePlayback(
  { baseUrl, token, sessionId, playbackId, hlsCookie, timeoutMs },
  fetchImpl = fetch,
) {
  let deleteFailures = 0;
  let delViewer = null;
  let delHls = null;
  if (sessionId && playbackId) {
    delViewer = await releaseSession(baseUrl, token, sessionId, playbackId, timeoutMs, fetchImpl);
    if (delViewer < 200 || delViewer >= 300) deleteFailures += 1;
  }
  if ((sessionId && playbackId) || hlsCookie) {
    delHls = await clearHlsAuth(baseUrl, token, timeoutMs, fetchImpl);
    if (delHls < 200 || delHls >= 300) deleteFailures += 1;
  }
  const delLabel = delViewer == null
    ? (delHls == null ? "-" : `hls:${delHls}`)
    : (delHls == null ? String(delViewer) : `${delViewer}/hls:${delHls}`);
  return { delViewer, delHls, delLabel, deleteFailures };
}

/** Envía el resultado real de la prueba de una fuente al gateway. Nunca lanza. */
export async function reportSourceHealth(
  { baseUrl, token, sourceId, ok, at = new Date().toISOString(), timeoutMs = 12_000 },
  fetchImpl = fetch,
) {
  try {
    const res = await fetchWithTimeout(
      `${baseUrl}/v1/sources/${encodeURIComponent(sourceId)}/health`,
      {
        method: "POST",
        headers: authHeaders(token),
        body: JSON.stringify({ ok: Boolean(ok), at }),
      },
      timeoutMs,
      fetchImpl,
    );
    if (res.ok) {
      return { ok: true, status: String(res.status), error: null };
    }
    const errText = await res.text().catch(() => "");
    const suffix = errText ? ` ${maskSecrets(errText).slice(0, 80)}` : "";
    return { ok: false, status: `http_${res.status}`, error: `POST /v1/sources/${sourceId}/health ${res.status}${suffix}` };
  } catch (err) {
    const message = maskSecrets(err instanceof Error ? err.message : String(err));
    return { ok: false, status: "error", error: `POST /v1/sources/${sourceId}/health failed: ${message}` };
  }
}

function maskDeep(value) {
  if (typeof value === "string") return maskSecrets(value);
  if (Array.isArray(value)) return value.map(maskDeep);
  if (value && typeof value === "object") {
    const out = {};
    for (const [key, item] of Object.entries(value)) {
      out[key] = maskDeep(item);
    }
    return out;
  }
  return value;
}

export function formatJsonReport(report) {
  return JSON.stringify(maskDeep(report));
}

function printHelp() {
  log(`Uso: node scripts/smoke-live.mjs [opciones]
  --base-url <url>     (BOOTLEAGUE_URL o http://127.0.0.1:8080)
  --token <token>      (BOOTLEAGUE_TOKEN)
  --limit <n>          fuentes a probar (3)
  --channels <a,b>     filtro parcial por nombre de canal
  --min-ok <n>         mínimo de aciertos (1)
  --timeout-ms <ms>    (12000)
  --attempts <n>       reintentos de manifiesto (2)
  --report-health      reporta ok/fallo real a POST /v1/sources/:id/health
  --all-sources        incluye todas las fuentes de cada canal hasta --limit
  --json               imprime un único JSON estructurado por stdout`);
}

function pad(s, w, truncate = true) {
  const t = String(s ?? "");
  if (t.length >= w) return truncate ? t.slice(0, w) : t;
  return t + " ".repeat(w - t.length);
}

/** Formatea la tabla humana sin truncar reason, statErr ni del. */
export function formatResultsTable(rows) {
  const reasonW = Math.max(24, ...rows.map((r) => String(r.reason ?? "").length));
  const statW = Math.max(24, ...rows.map((r) => String(r.statError ?? "").length));
  const delW = Math.max(12, ...rows.map((r) => String(r.del ?? "").length));
  const header = `${pad("canal", 22)} ${pad("label", 14)} ${pad("ok", 4)} ${pad("m3u8", 5)} ${pad("reason", reasonW, false)} ${pad("ms", 6)} ${pad("statErr", statW, false)} ${pad("segmento", 16)} ${pad("del", delW, false)}`;
  const lines = rows.map(
    (r) =>
      `${pad(r.canal, 22)} ${pad(r.label, 14)} ${pad(r.resultado, 4)} ${pad(r.manifest, 5)} ${pad(r.reason, reasonW, false)} ${pad(r.ms, 6)} ${pad(r.statError, statW, false)} ${pad(r.seg, 16)} ${pad(r.del, delW, false)}`,
  );
  return [header, ...lines].join("\n");
}

async function main() {
  const args = parseArgs(process.argv);
  let deleteFailures = 0;
  let okCount = 0;
  let reportedOk = 0;
  let reportedFail = 0;
  let reportFailures = 0;
  let health = null;
  const rows = [];

  try {
    health = await readHealth(args.baseUrl, args.timeoutMs, args.json);
    const catalog = await readCatalog(args.baseUrl, args.token, args.timeoutMs);
    const targets = pickTargets(catalog, {
      limit: args.limit,
      channelFilters: args.channels,
      allSources: args.allSources,
    });
    if (!targets.length) {
      logErr("No hay fuentes en el catálogo para probar.");
      process.exit(1);
    }
    if (!args.json) log(`Probando ${targets.length} fuente(s), secuencial…`);

    for (const { channel, source } of targets) {
      const label = source.label ?? "-";
      const row = {
        canal: channel.name,
        sourceId: source.id,
        label,
        resultado: "FAIL",
        ok: false,
        manifest: "-",
        manifestStatus: null,
        reason: "",
        ms: 0,
        statError: "-",
        seg: "-",
        del: "-",
        healthReportStatus: null,
      };
      let sessionId = null;
      let playbackId = null;
      let hlsCookie = "";

      try {
        const opened = await fetchWithTimeout(
          `${args.baseUrl}/v1/sessions`,
          {
            method: "POST",
            headers: sessionPostHeaders(args.baseUrl, args.token),
            body: JSON.stringify({ aceId: source.acestreamId }),
          },
          args.timeoutMs,
        );
        if (opened.status !== 201) {
          const errText = await opened.text();
          row.reason = `session ${opened.status}`;
          logErr(maskSecrets(errText));
          rows.push(row);
          continue;
        }
        const session = await opened.json();
        sessionId = session.sessionId;
        playbackId = session.playbackId;
        const shaped = validatePublicSession(session);
        if (!shaped.ok) {
          row.reason = shaped.reason;
          rows.push(row);
          continue;
        }
        const setCookie = opened.headers.get("set-cookie") ?? "";
        const parsed = parseHlsCookie(setCookie, args.baseUrl);
        hlsCookie = parsed.pair;
        if (parsed.issues.length) {
          row.reason = parsed.issues.join(", ");
          rows.push(row);
          continue;
        }
        const manifestPath = shaped.manifestPath;

        const probe = await tryManifestAndStat(
          args.baseUrl,
          args.token,
          sessionId,
          manifestPath,
          hlsCookie,
          args.timeoutMs,
          args.attempts,
        );
        row.manifest = probe.manifestStatus ?? "-";
        row.manifestStatus = probe.manifestStatus;
        row.reason = probe.reason || "-";
        row.ms = probe.ms;
        row.statError = probe.statLine ?? "-";

        let segSummary = "-";
        if (probe.ok) {
          const segUrl = firstSegmentUrl(probe.playlist, `${args.baseUrl}${manifestPath}`);
          const absoluteSeg = segUrl.startsWith("http") ? segUrl : `${args.baseUrl}${segUrl}`;
          const seg = await probeSegment(absoluteSeg, hlsCookie, args.timeoutMs);
          segSummary = `${seg.status}/${seg.bytes}/${seg.tsOk ? "0x47" : "no"}`;
          if (seg.status === 200 && seg.tsOk) {
            row.resultado = "OK";
            row.ok = true;
            okCount += 1;
          } else {
            row.reason = row.reason === "-" ? "segmento inválido" : row.reason;
          }
        }
        row.seg = segSummary;
      } catch (err) {
        row.reason = err instanceof Error ? err.message : String(err);
        logErr(row.reason);
      } finally {
        const tear = await teardownSmokePlayback({
          baseUrl: args.baseUrl,
          token: args.token,
          sessionId,
          playbackId,
          hlsCookie,
          timeoutMs: args.timeoutMs,
        });
        if (tear.delLabel !== "-") row.del = tear.delLabel;
        deleteFailures += tear.deleteFailures;

        if (args.reportHealth) {
          const report = await reportSourceHealth({
            baseUrl: args.baseUrl,
            token: args.token,
            sourceId: source.id,
            ok: row.ok,
            at: new Date().toISOString(),
            timeoutMs: args.timeoutMs,
          });
          row.healthReportStatus = report.status;
          if (report.ok) {
            if (row.ok) reportedOk += 1;
            else reportedFail += 1;
          } else {
            reportFailures += 1;
            logErr(report.error ?? `report_health ${report.status}`);
          }
        }
      }
      rows.push(row);
    }
  } catch (err) {
    logErr(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }

  if (args.json) {
    console.log(
      formatJsonReport({
        health,
        targets: rows.map((r) => ({
          channel: r.canal,
          sourceId: r.sourceId,
          label: r.label,
          ok: r.ok,
          manifestStatus: r.manifestStatus,
          reason: r.reason,
          ms: r.ms,
          statLine: r.statError,
          seg: r.seg,
          del: r.del,
          healthReportStatus: r.healthReportStatus,
        })),
        okCount,
        minOk: args.minOk,
        deleteFailures,
        reportFailures,
      }),
    );
  } else {
    log("");
    log(formatResultsTable(rows));
    const reportSuffix = args.reportHealth
      ? ` reportedOk=${reportedOk} reportedFail=${reportedFail} reportFailures=${reportFailures}`
      : "";
    log(`\nok=${okCount} minOk=${args.minOk} deleteFailures=${deleteFailures}${reportSuffix}`);
  }

  const success = okCount >= args.minOk && deleteFailures === 0;
  process.exit(success ? 0 : 1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    logErr(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}