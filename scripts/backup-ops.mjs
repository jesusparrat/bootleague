import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  scryptSync,
} from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  chmod,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { gunzipSync, gzipSync } from "node:zlib";

export const BACKUP_MAGIC = "BOOTLEAGUE_BACKUP";
export const BACKUP_VERSION = 1;
export const SCRYPT_PARAMS = Object.freeze({
  N: 32_768,
  r: 8,
  p: 1,
  maxmem: 67_108_864,
  keyLen: 32,
});
const GCM_AUTH_TAG_BYTES = 16;
const MAX_HEADER_BYTES = 16_384;
const FORBIDDEN_CLI_FLAGS = new Set(["--passphrase", "-p", "--password", "--pass"]);

function sha256Hex(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

export function validateRelativePosixPath(relPath) {
  if (typeof relPath !== "string" || relPath.length === 0) {
    throw new Error("Ruta relativa de archivo vacía en el backup.");
  }
  if (
    relPath.includes("\0")
    || relPath.includes("\\")
    || relPath.startsWith("/")
    || /^[a-zA-Z]:/.test(relPath)
  ) {
    throw new Error(`Ruta no permitida en el backup: ${relPath}`);
  }
  const segments = relPath.split("/");
  if (segments.some((seg) => seg === "" || seg === "." || seg === "..")) {
    throw new Error(`Ruta con traversal o segmentos vacíos en el backup: ${relPath}`);
  }
  return relPath;
}

export async function assertOutputOutsideGitRepo(targetPath) {
  let current = path.resolve(targetPath);
  // Si el archivo no existe aún, inspeccionar desde su directorio padre.
  current = path.dirname(current);
  while (true) {
    try {
      await lstat(path.join(current, ".git"));
      throw new Error(
        `Por seguridad, no se permite guardar copias de seguridad dentro del repositorio git (${current}). Elige una ruta externa (por ejemplo fuera del proyecto).`,
      );
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
        // continuar subiendo
      } else {
        throw error;
      }
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
}

export function verifySqliteIntegrity(dbPath) {
  const db = new DatabaseSync(dbPath, { open: true, readOnly: true });
  try {
    const rows = db.prepare("PRAGMA integrity_check;").all();
    if (!Array.isArray(rows) || rows.length === 0) {
      throw new Error("PRAGMA integrity_check no devolvió resultados.");
    }
    for (const row of rows) {
      const value = Object.values(row)[0];
      if (value !== "ok") {
        throw new Error(`Integridad SQLite fallida: ${String(value)}`);
      }
    }
    return "ok";
  } finally {
    db.close();
  }
}

export function snapshotSqliteConsistent(srcDbPath, destDbPath) {
  const escapedDest = destDbPath.replace(/'/g, "''");
  const db = new DatabaseSync(srcDbPath, { open: true });
  try {
    db.exec("PRAGMA busy_timeout = 5000;");
    db.exec(`VACUUM INTO '${escapedDest}';`);
  } finally {
    db.close();
  }
  verifySqliteIntegrity(destDbPath);
}

export function validateCatalogJson(rawText) {
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error("catalog.json no contiene JSON válido.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("catalog.json debe ser un objeto JSON.");
  }
  if (!Array.isArray(parsed.channels)) {
    throw new Error("catalog.json debe incluir un array 'channels'.");
  }
  return parsed;
}

export function validateM3uSourcesJson(rawText) {
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error("m3u-sources.json no contiene JSON válido.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("m3u-sources.json debe ser un objeto JSON.");
  }
  if (!Array.isArray(parsed.sources)) {
    throw new Error("m3u-sources.json debe incluir un array 'sources'.");
  }
  return parsed;
}

async function collectDirectoryFiles(rootDir, prefix = "") {
  const entries = await readdir(rootDir, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  const files = [];
  for (const entry of entries) {
    const fullPath = path.join(rootDir, entry.name);
    const info = await lstat(fullPath);
    if (info.isSymbolicLink()) {
      throw new Error(`Enlace simbólico no permitido al archivar: ${fullPath}`);
    }
    const relPath = prefix ? `${prefix}/${entry.name}` : entry.name;
    validateRelativePosixPath(relPath);
    if (info.isDirectory()) {
      files.push(...(await collectDirectoryFiles(fullPath, relPath)));
    } else if (info.isFile()) {
      const data = await readFile(fullPath);
      files.push({
        path: relPath,
        sha256: sha256Hex(data),
        size: data.length,
        contentBase64: data.toString("base64"),
      });
    }
  }
  return files;
}

export function encryptBackupBundle(bundleObj, passphrase, nowIso = new Date().toISOString()) {
  if (typeof passphrase !== "string" || passphrase.length < 8) {
    throw new Error("La passphrase debe tener al menos 8 caracteres.");
  }
  const salt = randomBytes(32);
  const iv = randomBytes(12);
  const header = {
    magic: BACKUP_MAGIC,
    version: BACKUP_VERSION,
    kdf: "scrypt",
    scrypt: { ...SCRYPT_PARAMS },
    cipher: "aes-256-gcm",
    salt: salt.toString("base64"),
    iv: iv.toString("base64"),
    createdAt: nowIso,
  };
  const headerBytes = Buffer.from(JSON.stringify(header), "utf8");
  const headerLen = Buffer.alloc(4);
  headerLen.writeUInt32BE(headerBytes.length, 0);

  const key = scryptSync(passphrase, salt, SCRYPT_PARAMS.keyLen, {
    N: SCRYPT_PARAMS.N,
    r: SCRYPT_PARAMS.r,
    p: SCRYPT_PARAMS.p,
    maxmem: SCRYPT_PARAMS.maxmem,
  });
  try {
    const plaintext = gzipSync(Buffer.from(JSON.stringify(bundleObj), "utf8"), { level: 6 });
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(headerBytes);
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const authTag = cipher.getAuthTag();
    return Buffer.concat([headerLen, headerBytes, authTag, ciphertext]);
  } finally {
    key.fill(0);
  }
}

export function decryptBackupBundle(buffer, passphrase) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4 + 2 + GCM_AUTH_TAG_BYTES + 1) {
    throw new Error("Archivo de backup truncado o demasiado pequeño.");
  }
  if (typeof passphrase !== "string" || passphrase.length === 0) {
    throw new Error("Passphrase obligatoria para descifrar el backup.");
  }
  const headerLen = buffer.readUInt32BE(0);
  if (headerLen < 2 || headerLen > MAX_HEADER_BYTES) {
    throw new Error("Cabecera de backup inválida.");
  }
  const headerEnd = 4 + headerLen;
  const tagEnd = headerEnd + GCM_AUTH_TAG_BYTES;
  if (buffer.length <= tagEnd) {
    throw new Error("Archivo de backup truncado.");
  }
  const headerBytes = buffer.subarray(4, headerEnd);
  let header;
  try {
    header = JSON.parse(headerBytes.toString("utf8"));
  } catch {
    throw new Error("Cabecera JSON de backup corrupta.");
  }
  if (!header || typeof header !== "object" || header.magic !== BACKUP_MAGIC) {
    throw new Error("Formato de backup desconocido (magic inválido).");
  }
  if (header.version !== BACKUP_VERSION) {
    throw new Error(`Versión de backup no soportada: ${String(header.version)}`);
  }
  if (header.cipher !== "aes-256-gcm" || header.kdf !== "scrypt") {
    throw new Error("Algoritmo de cifrado o KDF no soportado.");
  }
  const scryptCfg = header.scrypt;
  if (
    !scryptCfg
    || !Number.isInteger(scryptCfg.N)
    || scryptCfg.N < 16_384
    || scryptCfg.N > 262_144
    || (scryptCfg.N & (scryptCfg.N - 1)) !== 0
    || !Number.isInteger(scryptCfg.r)
    || scryptCfg.r < 1
    || scryptCfg.r > 32
    || !Number.isInteger(scryptCfg.p)
    || scryptCfg.p < 1
    || scryptCfg.p > 8
    || scryptCfg.keyLen !== 32
  ) {
    throw new Error("Parámetros Scrypt del backup no válidos.");
  }
  const salt = Buffer.from(String(header.salt ?? ""), "base64");
  const iv = Buffer.from(String(header.iv ?? ""), "base64");
  if (salt.length !== 32 || iv.length !== 12) {
    throw new Error("Salt o nonce IV del backup no válidos.");
  }
  const authTag = buffer.subarray(headerEnd, tagEnd);
  const ciphertext = buffer.subarray(tagEnd);

  const maxmem = Math.max(SCRYPT_PARAMS.maxmem, 256 * scryptCfg.N * scryptCfg.r);
  const key = scryptSync(passphrase, salt, 32, {
    N: scryptCfg.N,
    r: scryptCfg.r,
    p: scryptCfg.p,
    maxmem,
  });
  let compressed;
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAAD(headerBytes);
    decipher.setAuthTag(authTag);
    compressed = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch {
    throw new Error("Error de autenticación GCM: passphrase incorrecta o backup manipulado.");
  } finally {
    key.fill(0);
  }

  let bundle;
  try {
    bundle = JSON.parse(gunzipSync(compressed).toString("utf8"));
  } catch {
    throw new Error("Contenido comprimido del backup corrupto.");
  }
  if (!bundle || typeof bundle !== "object" || bundle.formatVersion !== BACKUP_VERSION) {
    throw new Error("Estructura interna del backup no válida.");
  }
  return { header, bundle };
}

async function createPrivateTempDir(prefix) {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  try {
    await chmod(dir, 0o700);
  } catch {
    // Windows NTFS ignores POSIX mode bits; user tmpdir is already per-user.
  }
  return dir;
}

function decodeAndCheckEntry(entry, label) {
  if (!entry || typeof entry !== "object" || typeof entry.contentBase64 !== "string" || typeof entry.sha256 !== "string") {
    throw new Error(`Componente faltante o inválido en backup: ${label}`);
  }
  const data = Buffer.from(entry.contentBase64, "base64");
  if (sha256Hex(data) !== entry.sha256) {
    throw new Error(`SHA-256 no coincide para ${label}.`);
  }
  return data;
}

export async function createEncryptedBackup({
  dataDir,
  caddyDataDir = null,
  outputPath,
  passphrase,
  consistencyMode = "quiesced",
  allowInsideRepoForTest = false,
}) {
  if (!allowInsideRepoForTest) {
    await assertOutputOutsideGitRepo(outputPath);
  }
  const tempDir = await createPrivateTempDir("bootleague-bak-create-");
  try {
    const srcDbPath = path.join(dataDir, "auth.db");
    const snapDbPath = path.join(tempDir, "auth.snapshot.db");
    snapshotSqliteConsistent(srcDbPath, snapDbPath);
    const dbBuffer = await readFile(snapDbPath);

    const catalogPath = path.join(dataDir, "catalog.json");
    const catalogRaw = await readFile(catalogPath, "utf8");
    validateCatalogJson(catalogRaw);
    const catalogBuffer = Buffer.from(catalogRaw, "utf8");

    let m3uEntry = null;
    const m3uPath = path.join(dataDir, "m3u-sources.json");
    try {
      const m3uRaw = await readFile(m3uPath, "utf8");
      validateM3uSourcesJson(m3uRaw);
      const m3uBuffer = Buffer.from(m3uRaw, "utf8");
      m3uEntry = {
        sha256: sha256Hex(m3uBuffer),
        size: m3uBuffer.length,
        contentBase64: m3uBuffer.toString("base64"),
      };
    } catch (error) {
      if (!(error && typeof error === "object" && "code" in error && error.code === "ENOENT")) {
        throw error;
      }
    }

    let caddyFiles = [];
    let hasCaddyData = false;
    if (caddyDataDir) {
      const info = await stat(caddyDataDir);
      if (!info.isDirectory()) {
        throw new Error(`caddyDataDir no es un directorio: ${caddyDataDir}`);
      }
      caddyFiles = await collectDirectoryFiles(caddyDataDir);
      hasCaddyData = true;
    }

    const createdAt = new Date().toISOString();
    const bundle = {
      formatVersion: BACKUP_VERSION,
      createdAt,
      consistencyMode,
      components: {
        authDb: {
          sha256: sha256Hex(dbBuffer),
          size: dbBuffer.length,
          contentBase64: dbBuffer.toString("base64"),
        },
        catalogJson: {
          sha256: sha256Hex(catalogBuffer),
          size: catalogBuffer.length,
          contentBase64: catalogBuffer.toString("base64"),
        },
        m3uSourcesJson: m3uEntry,
        caddyData: {
          included: hasCaddyData,
          files: caddyFiles,
        },
      },
    };

    const encrypted = encryptBackupBundle(bundle, passphrase, createdAt);
    await mkdir(path.dirname(outputPath), { recursive: true });
    const tmpOut = `${outputPath}.tmp-${process.pid}-${Date.now()}`;
    await writeFile(tmpOut, encrypted, { mode: 0o600 });
    try {
      await chmod(tmpOut, 0o600);
    } catch {
      // Windows NTFS
    }
    await rename(tmpOut, outputPath);

    const verified = await verifyEncryptedBackup({ backupPath: outputPath, passphrase });
    return {
      outputPath,
      bytes: encrypted.length,
      ...verified,
    };
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

async function extractAndVerifyBundle(backupPath, passphrase) {
  const raw = await readFile(backupPath);
  const { header, bundle } = decryptBackupBundle(raw, passphrase);
  const components = bundle.components;
  if (!components || typeof components !== "object") {
    throw new Error("El backup no contiene sección 'components'.");
  }

  const dbBuffer = decodeAndCheckEntry(components.authDb, "auth.db");
  const catalogBuffer = decodeAndCheckEntry(components.catalogJson, "catalog.json");
  validateCatalogJson(catalogBuffer.toString("utf8"));

  let m3uBuffer = null;
  if (components.m3uSourcesJson !== null && components.m3uSourcesJson !== undefined) {
    m3uBuffer = decodeAndCheckEntry(components.m3uSourcesJson, "m3u-sources.json");
    validateM3uSourcesJson(m3uBuffer.toString("utf8"));
  }

  const caddyFiles = [];
  const caddySection = components.caddyData;
  const hasCaddyData = Boolean(caddySection && caddySection.included);
  if (caddySection && Array.isArray(caddySection.files)) {
    const seen = new Set();
    for (const fileEntry of caddySection.files) {
      const relPath = validateRelativePosixPath(fileEntry.path);
      if (seen.has(relPath)) {
        throw new Error(`Ruta duplicada en caddy_data: ${relPath}`);
      }
      seen.add(relPath);
      const data = decodeAndCheckEntry(fileEntry, `caddy_data/${relPath}`);
      caddyFiles.push({ path: relPath, data });
    }
  }

  const verifyDir = await createPrivateTempDir("bootleague-bak-verify-");
  try {
    const tempDbPath = path.join(verifyDir, "auth.db");
    await writeFile(tempDbPath, dbBuffer, { mode: 0o600 });
    const sqliteIntegrity = verifySqliteIntegrity(tempDbPath);
    return {
      header,
      bundle,
      dbBuffer,
      catalogBuffer,
      m3uBuffer,
      hasCaddyData,
      caddyFiles,
      sqliteIntegrity,
    };
  } finally {
    await rm(verifyDir, { recursive: true, force: true });
  }
}

export async function verifyEncryptedBackup({ backupPath, passphrase }) {
  const verified = await extractAndVerifyBundle(backupPath, passphrase);
  return {
    version: verified.header.version,
    createdAt: verified.header.createdAt,
    consistencyMode: verified.bundle.consistencyMode ?? "unknown",
    sqliteIntegrity: verified.sqliteIntegrity,
    authDbBytes: verified.dbBuffer.length,
    catalogBytes: verified.catalogBuffer.length,
    hasM3uSources: verified.m3uBuffer !== null,
    hasCaddyData: verified.hasCaddyData,
    caddyFileCount: verified.caddyFiles.length,
  };
}

async function moveIfExists(src, dest) {
  try {
    await stat(src);
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
      return false;
    }
    throw error;
  }
  await mkdir(path.dirname(dest), { recursive: true });
  await cp(src, dest, { recursive: true });
  await rm(src, { recursive: true, force: true });
  return true;
}

export async function restoreEncryptedBackup({
  backupPath,
  passphrase,
  dataDir,
  caddyDataDir = null,
  includeCaddyData = false,
  rollbackRootDir,
  gatewayRunningCheck = () => false,
  afterWriteHook = null,
  allowInsideRepoForTest = false,
}) {
  if (gatewayRunningCheck()) {
    throw new Error("El gateway está en ejecución. Detén el gateway antes de restaurar auth.db y los ficheros de estado.");
  }
  if (!rollbackRootDir) {
    throw new Error("rollbackRootDir es obligatorio para conservar copia previa antes de restaurar.");
  }
  if (!allowInsideRepoForTest) {
    await assertOutputOutsideGitRepo(rollbackRootDir);
  }

  // 1. Verificar por completo en directorio temporal ANTES de tocar archivos actuales.
  const verified = await extractAndVerifyBundle(backupPath, passphrase);
  if (includeCaddyData && !verified.hasCaddyData) {
    throw new Error("El backup no incluye caddy_data; no se sobrescribirá el directorio caddy_data actual.");
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const rollbackDir = path.join(rollbackRootDir, `rollback-${stamp}-${process.pid}`);
  const rollbackDataDir = path.join(rollbackDir, "data");
  const rollbackCaddyDir = path.join(rollbackDir, "caddy_data");
  await mkdir(rollbackDataDir, { recursive: true });
  await mkdir(dataDir, { recursive: true });

  const dataFiles = ["auth.db", "auth.db-wal", "auth.db-shm", "catalog.json", "m3u-sources.json"];
  const movedDataFiles = [];
  let movedCaddy = false;

  try {
    // 2. Guardar copia previa para rollback antes de sobrescribir.
    for (const fileName of dataFiles) {
      const moved = await moveIfExists(
        path.join(dataDir, fileName),
        path.join(rollbackDataDir, fileName),
      );
      if (moved) movedDataFiles.push(fileName);
    }
    if (includeCaddyData && caddyDataDir) {
      movedCaddy = await moveIfExists(caddyDataDir, rollbackCaddyDir);
    }

    // 3. Escribir ficheros restaurados (sin -wal/-shm residuales).
    const restoredDbPath = path.join(dataDir, "auth.db");
    await writeFile(restoredDbPath, verified.dbBuffer, { mode: 0o600 });
    await writeFile(path.join(dataDir, "catalog.json"), verified.catalogBuffer, { mode: 0o600 });
    if (verified.m3uBuffer !== null) {
      await writeFile(path.join(dataDir, "m3u-sources.json"), verified.m3uBuffer, { mode: 0o600 });
    }
    if (includeCaddyData && caddyDataDir && verified.hasCaddyData) {
      await mkdir(caddyDataDir, { recursive: true });
      for (const file of verified.caddyFiles) {
        const relPath = validateRelativePosixPath(file.path);
        const target = path.join(caddyDataDir, ...relPath.split("/"));
        await mkdir(path.dirname(target), { recursive: true });
        await writeFile(target, file.data, { mode: 0o600 });
      }
    }

    // 4. Re-verificar en destino (SQLite integrity_check + JSON).
    verifySqliteIntegrity(restoredDbPath);
    validateCatalogJson(await readFile(path.join(dataDir, "catalog.json"), "utf8"));
    if (verified.m3uBuffer !== null) {
      validateM3uSourcesJson(await readFile(path.join(dataDir, "m3u-sources.json"), "utf8"));
    }
    if (afterWriteHook) {
      await afterWriteHook({ dataDir, caddyDataDir, rollbackDir });
    }

    return {
      restoredAt: new Date().toISOString(),
      rollbackDir,
      sqliteIntegrity: "ok",
      restoredM3uSources: verified.m3uBuffer !== null,
      restoredCaddyData: Boolean(includeCaddyData && caddyDataDir && verified.hasCaddyData),
      caddyFileCount: includeCaddyData && caddyDataDir && verified.hasCaddyData ? verified.caddyFiles.length : 0,
    };
  } catch (error) {
    // Rollback automático del estado previo ante cualquier fallo durante escritura o verificación posterior.
    for (const fileName of dataFiles) {
      await rm(path.join(dataDir, fileName), { force: true });
      if (movedDataFiles.includes(fileName)) {
        await cp(path.join(rollbackDataDir, fileName), path.join(dataDir, fileName));
      }
    }
    if (includeCaddyData && caddyDataDir) {
      await rm(caddyDataDir, { recursive: true, force: true });
      if (movedCaddy) {
        await cp(rollbackCaddyDir, caddyDataDir, { recursive: true });
      }
    }
    throw error;
  }
}

export function parseCliArgs(argv) {
  for (const arg of argv) {
    const flag = arg.split("=")[0];
    if (FORBIDDEN_CLI_FLAGS.has(flag)) {
      throw new Error(
        "No se permite pasar la passphrase por línea de comandos. Introdúcela de forma interactiva cuando el script la solicite.",
      );
    }
  }
  const command = argv[0];
  if (!command || !["backup", "verify", "restore"].includes(command)) {
    throw new Error("Uso: node scripts/backup-ops.mjs <backup|verify|restore> [--docker] [--output <ruta> | --input <ruta>] [--data-dir <dir>] [--caddy-dir <dir>] [--rollback-dir <dir>] [--include-caddy-data]");
  }
  const opts = {
    command,
    docker: false,
    includeCaddyData: false,
    output: null,
    input: null,
    dataDir: null,
    caddyDir: null,
    rollbackDir: null,
    gatewayContainer: "bootleague-gateway-1",
    catalogVolume: "bootleague_catalog",
    caddyVolume: "bootleague_caddy_data",
  };
  for (let i = 1; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--docker") opts.docker = true;
    else if (arg === "--include-caddy-data") opts.includeCaddyData = true;
    else if (arg === "--output") opts.output = argv[++i] ?? null;
    else if (arg === "--input") opts.input = argv[++i] ?? null;
    else if (arg === "--data-dir") opts.dataDir = argv[++i] ?? null;
    else if (arg === "--caddy-dir") opts.caddyDir = argv[++i] ?? null;
    else if (arg === "--rollback-dir") opts.rollbackDir = argv[++i] ?? null;
    else if (arg === "--gateway-container") opts.gatewayContainer = argv[++i] ?? opts.gatewayContainer;
    else if (arg === "--catalog-volume") opts.catalogVolume = argv[++i] ?? opts.catalogVolume;
    else if (arg === "--caddy-volume") opts.caddyVolume = argv[++i] ?? opts.caddyVolume;
    else throw new Error(`Opción desconocida: ${arg}`);
  }
  return opts;
}

function runDocker(args) {
  const res = spawnSync("docker", args, { encoding: "utf8", timeout: 120_000 });
  if (res.status !== 0) {
    throw new Error(`docker ${args.join(" ")} falló (${res.status}): ${(res.stderr || res.stdout).trim()}`);
  }
  return res.stdout.trim();
}

function isDockerContainerRunning(containerName) {
  const res = spawnSync("docker", ["inspect", "-f", "{{.State.Running}}", containerName], {
    encoding: "utf8",
    timeout: 15_000,
  });
  return res.status === 0 && res.stdout.trim() === "true";
}

export function buildExportDockerVolumeArgs(volumeName, targetDir) {
  return [
    "run",
    "--rm",
    "-v",
    `${volumeName}:/src:ro`,
    "-v",
    `${path.resolve(targetDir)}:/dst`,
    "alpine:3.21",
    "sh",
    "-eu",
    "-c",
    'for entry in /src/* /src/.[!.]* /src/..?*; do [ -e "$entry" ] || continue; cp -a "$entry" /dst/; done',
  ];
}

export function buildImportDockerVolumeArgs(volumeName, sourceDir, ownerSpec = null) {
  const chownCmd = ownerSpec ? ` && chown -R ${ownerSpec} /dst` : "";
  return [
    "run",
    "--rm",
    "-v",
    `${volumeName}:/dst`,
    "-v",
    `${path.resolve(sourceDir)}:/src:ro`,
    "alpine:3.21",
    "sh",
    "-eu",
    "-c",
    `find /dst -mindepth 1 -maxdepth 1 -exec rm -rf -- {} + && for entry in /src/* /src/.[!.]* /src/..?*; do [ -e "$entry" ] || continue; cp -a "$entry" /dst/; done${chownCmd}`,
  ];
}

export async function exportDockerVolume(volumeName, targetDir, dockerRunner = runDocker) {
  await mkdir(targetDir, { recursive: true });
  dockerRunner(["volume", "inspect", volumeName]);
  dockerRunner(buildExportDockerVolumeArgs(volumeName, targetDir));
}

export async function importDockerVolume(
  volumeName,
  sourceDir,
  ownerSpec = null,
  dockerRunner = runDocker,
) {
  dockerRunner(["volume", "inspect", volumeName]);
  dockerRunner(buildImportDockerVolumeArgs(volumeName, sourceDir, ownerSpec));
}

function defaultDockerOps() {
  return {
    isContainerRunning: (name) => isDockerContainerRunning(name),
    stopContainer: (name) => runDocker(["stop", name]),
    startContainer: (name) => runDocker(["start", name]),
    exportVolume: (volumeName, targetDir) => exportDockerVolume(volumeName, targetDir),
    importVolume: (volumeName, sourceDir, ownerSpec = null) =>
      importDockerVolume(volumeName, sourceDir, ownerSpec),
  };
}

export async function runDockerBackup({
  outputPath,
  passphrase,
  gatewayContainer = "bootleague-gateway-1",
  catalogVolume = "bootleague_catalog",
  caddyVolume = "bootleague_caddy_data",
  allowInsideRepoForTest = false,
  dockerOps = defaultDockerOps(),
}) {
  if (!allowInsideRepoForTest) {
    await assertOutputOutsideGitRepo(outputPath);
  }
  const tempStage = await createPrivateTempDir("bootleague-docker-bak-");
  const wasRunning = dockerOps.isContainerRunning(gatewayContainer);
  let gatewayStopped = false;
  try {
    if (wasRunning) {
      dockerOps.stopContainer(gatewayContainer);
      gatewayStopped = true;
    }
    const dataStage = path.join(tempStage, "data");
    const caddyStage = path.join(tempStage, "caddy_data");
    await dockerOps.exportVolume(catalogVolume, dataStage);
    await dockerOps.exportVolume(caddyVolume, caddyStage);
    if (gatewayStopped) {
      dockerOps.startContainer(gatewayContainer);
      gatewayStopped = false;
    }
    return await createEncryptedBackup({
      dataDir: dataStage,
      caddyDataDir: caddyStage,
      outputPath,
      passphrase,
      consistencyMode: "docker_quiesced",
      allowInsideRepoForTest,
    });
  } finally {
    if (gatewayStopped) {
      try {
        dockerOps.startContainer(gatewayContainer);
      } catch {
        // best effort
      }
    }
    await rm(tempStage, { recursive: true, force: true });
  }
}

export async function runDockerRestore({
  backupPath,
  passphrase,
  rollbackRootDir,
  includeCaddyData = false,
  gatewayContainer = "bootleague-gateway-1",
  catalogVolume = "bootleague_catalog",
  caddyVolume = "bootleague_caddy_data",
  allowInsideRepoForTest = false,
  dockerOps = defaultDockerOps(),
}) {
  if (!allowInsideRepoForTest) {
    await assertOutputOutsideGitRepo(rollbackRootDir);
  }
  if (dockerOps.isContainerRunning(gatewayContainer)) {
    throw new Error(
      `El contenedor ${gatewayContainer} está en ejecución. Detén el gateway primero (docker stop ${gatewayContainer}) antes de restaurar.`,
    );
  }

  // 1. Verificar el backup íntegramente antes de exportar o modificar volúmenes reales.
  const precheck = await verifyEncryptedBackup({ backupPath, passphrase });
  if (includeCaddyData && !precheck.hasCaddyData) {
    throw new Error("El backup no incluye caddy_data; no se sobrescribirá el volumen caddy_data actual.");
  }

  const tempStage = await createPrivateTempDir("bootleague-docker-restore-");
  try {
    const dataStage = path.join(tempStage, "data");
    const caddyStage = path.join(tempStage, "caddy_data");

    // 2. Exportación fail-closed del estado real actual de los volúmenes antes de modificar nada.
    await dockerOps.exportVolume(catalogVolume, dataStage);
    if (includeCaddyData) {
      await dockerOps.exportVolume(caddyVolume, caddyStage);
    }

    // 3. Preparar staging restaurado y conservar copia previa del estado real en rollbackDir.
    const result = await restoreEncryptedBackup({
      backupPath,
      passphrase,
      dataDir: dataStage,
      caddyDataDir: includeCaddyData ? caddyStage : null,
      includeCaddyData,
      rollbackRootDir,
      gatewayRunningCheck: () => dockerOps.isContainerRunning(gatewayContainer),
      allowInsideRepoForTest,
    });

    const rollbackDataDir = path.join(result.rollbackDir, "data");
    const rollbackCaddyDir = path.join(result.rollbackDir, "caddy_data");
    let catalogMutated = false;
    let caddyMutated = false;

    // 4. Importar a los volúmenes Docker reales y re-verificar bajo una sola gestión de rollback.
    try {
      catalogMutated = true;
      await dockerOps.importVolume(catalogVolume, dataStage, "1000:1000");
      if (includeCaddyData && result.restoredCaddyData) {
        caddyMutated = true;
        await dockerOps.importVolume(caddyVolume, caddyStage, null);
      }

      // Re-exportar desde el volumen real para confirmar integridad en destino.
      const verifyDir = path.join(tempStage, "verify-live");
      await dockerOps.exportVolume(catalogVolume, verifyDir);
      verifySqliteIntegrity(path.join(verifyDir, "auth.db"));
      validateCatalogJson(await readFile(path.join(verifyDir, "catalog.json"), "utf8"));
      if (result.restoredM3uSources) {
        validateM3uSourcesJson(await readFile(path.join(verifyDir, "m3u-sources.json"), "utf8"));
      }
      return result;
    } catch (importError) {
      const rollbackErrors = [];
      if (catalogMutated) {
        try {
          await dockerOps.importVolume(catalogVolume, rollbackDataDir, "1000:1000");
        } catch (rbErr) {
          rollbackErrors.push(
            `rollback ${catalogVolume}: ${rbErr instanceof Error ? rbErr.message : String(rbErr)}`,
          );
        }
      }
      if (caddyMutated) {
        try {
          await dockerOps.importVolume(caddyVolume, rollbackCaddyDir, null);
        } catch (rbErr) {
          rollbackErrors.push(
            `rollback ${caddyVolume}: ${rbErr instanceof Error ? rbErr.message : String(rbErr)}`,
          );
        }
      }
      if (rollbackErrors.length > 0) {
        throw new Error(
          `Falló la restauración Docker (${importError instanceof Error ? importError.message : String(importError)}) y también falló el rollback automático (${rollbackErrors.join("; ")}). Copia previa en: ${result.rollbackDir}`,
        );
      }
      throw importError;
    }
  } finally {
    await rm(tempStage, { recursive: true, force: true });
  }
}

function promptPassphraseInteractive(label) {
  if (!process.stdin.isTTY) {
    throw new Error("Se requiere una terminal interactiva (TTY) para introducir la passphrase de forma oculta.");
  }
  return new Promise((resolve, reject) => {
    process.stdout.write(label);
    const stdin = process.stdin;
    const wasRaw = stdin.isRaw;
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    let value = "";
    const cleanup = () => {
      stdin.off("data", onData);
      stdin.setRawMode(Boolean(wasRaw));
      stdin.pause();
    };
    const onData = (ch) => {
      if (ch === "\r" || ch === "\n") {
        cleanup();
        process.stdout.write("\n");
        resolve(value);
      } else if (ch === "\u0003") {
        cleanup();
        process.stdout.write("\n");
        reject(new Error("Operación cancelada por el usuario."));
      } else if (ch === "\u007f" || ch === "\b") {
        if (value.length > 0) value = value.slice(0, -1);
      } else {
        value += ch;
      }
    };
    stdin.on("data", onData);
  });
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));

  if (opts.command === "verify") {
    if (!opts.input) throw new Error("Indica --input <ruta.blbak>.");
    const passphrase = await promptPassphraseInteractive("Passphrase del backup (oculta): ");
    const result = await verifyEncryptedBackup({ backupPath: opts.input, passphrase });
    console.log(JSON.stringify({ ok: true, action: "verify", ...result }, null, 2));
    return;
  }

  if (opts.command === "backup") {
    if (!opts.output) throw new Error("Indica --output <ruta-fuera-del-repo.blbak>.");
    await assertOutputOutsideGitRepo(opts.output);
    const p1 = await promptPassphraseInteractive("Nueva passphrase para cifrar el backup (oculta, >= 8 chars): ");
    const p2 = await promptPassphraseInteractive("Repite la passphrase (oculta): ");
    if (p1 !== p2) throw new Error("Las passphrases no coinciden.");

    if (!opts.docker) {
      if (!opts.dataDir) throw new Error("Indica --data-dir <dir> o usa --docker.");
      const result = await createEncryptedBackup({
        dataDir: opts.dataDir,
        caddyDataDir: opts.caddyDir,
        outputPath: opts.output,
        passphrase: p1,
        consistencyMode: "direct_vacuum_into",
      });
      console.log(JSON.stringify({ ok: true, action: "backup", ...result }, null, 2));
      return;
    }

    const result = await runDockerBackup({
      outputPath: opts.output,
      passphrase: p1,
      gatewayContainer: opts.gatewayContainer,
      catalogVolume: opts.catalogVolume,
      caddyVolume: opts.caddyVolume,
    });
    console.log(JSON.stringify({ ok: true, action: "backup", ...result }, null, 2));
    return;
  }

  if (opts.command === "restore") {
    if (!opts.input) throw new Error("Indica --input <ruta.blbak>.");
    if (!opts.rollbackDir) throw new Error("Indica --rollback-dir <ruta-fuera-del-repo>.");
    await assertOutputOutsideGitRepo(opts.rollbackDir);
    if (opts.includeCaddyData) {
      console.warn(
        "AVISO: --include-caddy-data restaurará certificados/claves TLS de caddy_data. Valora antes su vigencia.",
      );
    }
    const passphrase = await promptPassphraseInteractive("Passphrase del backup (oculta): ");

    if (!opts.docker) {
      if (!opts.dataDir) throw new Error("Indica --data-dir <dir> o usa --docker.");
      const result = await restoreEncryptedBackup({
        backupPath: opts.input,
        passphrase,
        dataDir: opts.dataDir,
        caddyDataDir: opts.caddyDir,
        includeCaddyData: opts.includeCaddyData,
        rollbackRootDir: opts.rollbackDir,
      });
      console.log(JSON.stringify({ ok: true, action: "restore", ...result }, null, 2));
      return;
    }

    const result = await runDockerRestore({
      backupPath: opts.input,
      passphrase,
      rollbackRootDir: opts.rollbackDir,
      includeCaddyData: opts.includeCaddyData,
      gatewayContainer: opts.gatewayContainer,
      catalogVolume: opts.catalogVolume,
      caddyVolume: opts.caddyVolume,
    });
    console.log(JSON.stringify({ ok: true, action: "restore", ...result }, null, 2));
  }
}

const isEntrypoint = process.argv[1]
  && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isEntrypoint) {
  main().catch((error) => {
    console.error(`ERROR: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  });
}
