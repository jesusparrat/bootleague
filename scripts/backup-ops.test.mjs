import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  assertOutputOutsideGitRepo,
  buildExportDockerVolumeArgs,
  buildImportDockerVolumeArgs,
  createEncryptedBackup,
  decryptBackupBundle,
  encryptBackupBundle,
  parseCliArgs,
  restoreEncryptedBackup,
  runDockerBackup,
  runDockerRestore,
  verifyEncryptedBackup,
  verifySqliteIntegrity,
} from "./backup-ops.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TEST_PASS = "clave-de-prueba-segura-2026!";

async function createSampleState(rootDir) {
  const dataDir = path.join(rootDir, "data");
  const caddyDir = path.join(rootDir, "caddy_data");
  await mkdir(dataDir, { recursive: true });
  await mkdir(path.join(caddyDir, "caddy", "certificates", "acme"), { recursive: true });

  // Crear auth.db en modo WAL con transacciones pendientes en el WAL (sin checkpoint manual).
  const dbPath = path.join(dataDir, "auth.db");
  const db = new DatabaseSync(dbPath);
  try {
    db.exec("PRAGMA journal_mode = WAL;");
    db.exec("PRAGMA synchronous = FULL;");
    db.exec("CREATE TABLE accounts (id TEXT PRIMARY KEY, name TEXT NOT NULL);");
    db.exec("CREATE TABLE devices (id TEXT PRIMARY KEY, account_id TEXT NOT NULL, name TEXT NOT NULL);");
    db.prepare("INSERT INTO accounts (id, name) VALUES (?, ?)").run("acc-1", "Familia");
    db.prepare("INSERT INTO devices (id, account_id, name) VALUES (?, ?, ?)").run("dev-1", "acc-1", "Salon TV");
    db.prepare("INSERT INTO devices (id, account_id, name) VALUES (?, ?, ?)").run("dev-2", "acc-1", "Movil");
  } finally {
    db.close();
  }

  await writeFile(
    path.join(dataDir, "catalog.json"),
    JSON.stringify({
      channels: [
        { id: "ch-1", name: "Canal Prueba", group: "Deportes", sources: [] },
      ],
    }, null, 2),
    "utf8",
  );
  await writeFile(
    path.join(dataDir, "m3u-sources.json"),
    JSON.stringify({
      sources: [
        { id: "src-1", name: "Lista ejemplo", url: "https://example.invalid/lista.m3u" },
      ],
    }, null, 2),
    "utf8",
  );
  await writeFile(
    path.join(caddyDir, "caddy", "certificates", "acme", "cert.crt"),
    "-----BEGIN CERTIFICATE-----\nTEST-CERT\n-----END CERTIFICATE-----\n",
    "utf8",
  );
  await writeFile(
    path.join(caddyDir, "caddy", "certificates", "acme", "cert.key"),
    "-----BEGIN PRIVATE KEY-----\nTEST-KEY\n-----END PRIVATE KEY-----\n",
    "utf8",
  );

  return { dataDir, caddyDir };
}

describe("PR #112: backup cifrado AES-256-GCM + Scrypt, restauración con rollback y runbook", () => {
  it("ciclo completo: backup WAL consistente -> cifrado -> verificación -> restauración aislada", async () => {
    const workDir = await mkdtemp(path.join(tmpdir(), "bootleague-bak-test-"));
    try {
      const { dataDir, caddyDir } = await createSampleState(path.join(workDir, "src"));
      const backupPath = path.join(workDir, "out", "bootleague.blbak");

      const created = await createEncryptedBackup({
        dataDir,
        caddyDataDir: caddyDir,
        outputPath: backupPath,
        passphrase: TEST_PASS,
        allowInsideRepoForTest: false,
      });
      assert.equal(created.sqliteIntegrity, "ok");
      assert.equal(created.hasM3uSources, true);
      assert.equal(created.hasCaddyData, true);
      assert.equal(created.caddyFileCount, 2);

      // Comprobar que el archivo cifrado no contiene datos en claro.
      const rawEncrypted = await readFile(backupPath);
      assert.equal(rawEncrypted.includes("Salon TV"), false);
      assert.equal(rawEncrypted.includes("TEST-KEY"), false);

      const verified = await verifyEncryptedBackup({ backupPath, passphrase: TEST_PASS });
      assert.equal(verified.sqliteIntegrity, "ok");
      assert.equal(verified.caddyFileCount, 2);

      // Restaurar por defecto (sin sobrescribir caddy_data existente salvo --include-caddy-data).
      const restoreDataDir = path.join(workDir, "dst", "data");
      const restoreCaddyDir = path.join(workDir, "dst", "caddy_data");
      const rollbackRoot = path.join(workDir, "rollbacks");
      await mkdir(restoreCaddyDir, { recursive: true });
      await writeFile(path.join(restoreCaddyDir, "keep-existing.txt"), "vigente", "utf8");

      const restoredDefault = await restoreEncryptedBackup({
        backupPath,
        passphrase: TEST_PASS,
        dataDir: restoreDataDir,
        caddyDataDir: restoreCaddyDir,
        includeCaddyData: false,
        rollbackRootDir: rollbackRoot,
      });
      assert.equal(restoredDefault.sqliteIntegrity, "ok");
      assert.equal(restoredDefault.restoredM3uSources, true);
      assert.equal(restoredDefault.restoredCaddyData, false);
      assert.equal(await readFile(path.join(restoreCaddyDir, "keep-existing.txt"), "utf8"), "vigente");

      // Verificar contenido SQLite y JSON restaurados.
      assert.equal(verifySqliteIntegrity(path.join(restoreDataDir, "auth.db")), "ok");
      const db = new DatabaseSync(path.join(restoreDataDir, "auth.db"), { readOnly: true });
      try {
        const devices = db.prepare("SELECT id, name FROM devices ORDER BY id").all();
        assert.deepEqual(
          devices.map((d) => ({ id: d.id, name: d.name })),
          [
            { id: "dev-1", name: "Salon TV" },
            { id: "dev-2", name: "Movil" },
          ],
        );
      } finally {
        db.close();
      }
      const catalog = JSON.parse(await readFile(path.join(restoreDataDir, "catalog.json"), "utf8"));
      assert.equal(catalog.channels[0].name, "Canal Prueba");
      const m3u = JSON.parse(await readFile(path.join(restoreDataDir, "m3u-sources.json"), "utf8"));
      assert.equal(m3u.sources[0].name, "Lista ejemplo");

      // Restaurar incluyendo caddy_data explícitamente.
      const restoredWithCaddy = await restoreEncryptedBackup({
        backupPath,
        passphrase: TEST_PASS,
        dataDir: restoreDataDir,
        caddyDataDir: restoreCaddyDir,
        includeCaddyData: true,
        rollbackRootDir: rollbackRoot,
      });
      assert.equal(restoredWithCaddy.restoredCaddyData, true);
      assert.equal(restoredWithCaddy.caddyFileCount, 2);
      const restoredKey = await readFile(
        path.join(restoreCaddyDir, "caddy", "certificates", "acme", "cert.key"),
        "utf8",
      );
      assert.match(restoredKey, /TEST-KEY/);
      // La copia previa de caddy_data debe haberse conservado en rollbackDir.
      assert.equal(
        await readFile(path.join(restoredWithCaddy.rollbackDir, "caddy_data", "keep-existing.txt"), "utf8"),
        "vigente",
      );
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
  });

  it("falla en cerrado ante passphrase incorrecta, archivo truncado, ciphertext manipulado, cabecera manipulada y versión desconocida", async () => {
    const workDir = await mkdtemp(path.join(tmpdir(), "bootleague-bak-tamper-"));
    try {
      const { dataDir, caddyDir } = await createSampleState(path.join(workDir, "src"));
      const backupPath = path.join(workDir, "valid.blbak");
      await createEncryptedBackup({
        dataDir,
        caddyDataDir: caddyDir,
        outputPath: backupPath,
        passphrase: TEST_PASS,
      });
      const validBytes = await readFile(backupPath);

      // 1. Passphrase incorrecta
      await assert.rejects(
        () => verifyEncryptedBackup({ backupPath, passphrase: "passphrase-incorrecta!" }),
        /GCM|passphrase/i,
      );

      // 2. Archivo truncado
      const truncatedPath = path.join(workDir, "truncated.blbak");
      await writeFile(truncatedPath, validBytes.subarray(0, Math.floor(validBytes.length / 2)));
      await assert.rejects(
        () => verifyEncryptedBackup({ backupPath: truncatedPath, passphrase: TEST_PASS }),
        /GCM|truncado/i,
      );

      // 3. Ciphertext manipulado (flip de 1 bit en el último byte)
      const tamperedCipher = Buffer.from(validBytes);
      tamperedCipher[tamperedCipher.length - 1] ^= 0x01;
      const tamperedCipherPath = path.join(workDir, "tampered-cipher.blbak");
      await writeFile(tamperedCipherPath, tamperedCipher);
      await assert.rejects(
        () => verifyEncryptedBackup({ backupPath: tamperedCipherPath, passphrase: TEST_PASS }),
        /GCM/i,
      );

      // 4. Cabecera manipulada (AAD protegido por GCM: cambiar un dígito de createdAt)
      const headerLen = validBytes.readUInt32BE(0);
      const headerStr = validBytes.subarray(4, 4 + headerLen).toString("utf8");
      const tamperedHeaderStr = headerStr.replace(
        /"createdAt":"(\d{4})-/,
        (_, year) => `"createdAt":"${String(Number(year) + 1).padStart(4, "0")}-`,
      );
      assert.notEqual(tamperedHeaderStr, headerStr);
      assert.equal(Buffer.byteLength(tamperedHeaderStr), headerLen);
      const tamperedHeader = Buffer.from(validBytes);
      Buffer.from(tamperedHeaderStr, "utf8").copy(tamperedHeader, 4);
      assert.throws(() => decryptBackupBundle(tamperedHeader, TEST_PASS), /GCM/i);

      // 5. Versión desconocida
      const badVersionHeaderStr = headerStr.replace('"version":1', '"version":9');
      const badVersionBuf = Buffer.from(validBytes);
      Buffer.from(badVersionHeaderStr, "utf8").copy(badVersionBuf, 4);
      assert.throws(() => decryptBackupBundle(badVersionBuf, TEST_PASS), /Versión de backup no soportada/);
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
  });

  it("rechaza traversal en caddy_data, rechaza restaurar con gateway activo y ejecuta rollback automático ante error", async () => {
    const workDir = await mkdtemp(path.join(tmpdir(), "bootleague-bak-guard-"));
    try {
      const { dataDir, caddyDir } = await createSampleState(path.join(workDir, "src"));
      const backupPath = path.join(workDir, "valid.blbak");
      await createEncryptedBackup({
        dataDir,
        caddyDataDir: caddyDir,
        outputPath: backupPath,
        passphrase: TEST_PASS,
      });

      // 1. Traversal en caddy_data dentro de un bundle cifrado legítimamente
      const dbBytes = await readFile(path.join(dataDir, "auth.db"));
      const catBytes = await readFile(path.join(dataDir, "catalog.json"));
      const badBundle = {
        formatVersion: 1,
        createdAt: new Date().toISOString(),
        consistencyMode: "test",
        components: {
          authDb: {
            sha256: (await import("node:crypto")).createHash("sha256").update(dbBytes).digest("hex"),
            size: dbBytes.length,
            contentBase64: dbBytes.toString("base64"),
          },
          catalogJson: {
            sha256: (await import("node:crypto")).createHash("sha256").update(catBytes).digest("hex"),
            size: catBytes.length,
            contentBase64: catBytes.toString("base64"),
          },
          m3uSourcesJson: null,
          caddyData: {
            included: true,
            files: [
              {
                path: "../escape.key",
                sha256: (await import("node:crypto")).createHash("sha256").update("x").digest("hex"),
                size: 1,
                contentBase64: Buffer.from("x").toString("base64"),
              },
            ],
          },
        },
      };
      const traversalPath = path.join(workDir, "traversal.blbak");
      await writeFile(traversalPath, encryptBackupBundle(badBundle, TEST_PASS));
      await assert.rejects(
        () => verifyEncryptedBackup({ backupPath: traversalPath, passphrase: TEST_PASS }),
        /traversal|no permitida/i,
      );

      // 2. Rechaza restaurar si gateway está activo sin tocar ficheros actuales
      const liveDataDir = path.join(workDir, "live", "data");
      await mkdir(liveDataDir, { recursive: true });
      await writeFile(path.join(liveDataDir, "catalog.json"), '{"channels":[{"id":"actual"}]}', "utf8");
      const rollbackRoot = path.join(workDir, "rollbacks");
      await assert.rejects(
        () => restoreEncryptedBackup({
          backupPath,
          passphrase: TEST_PASS,
          dataDir: liveDataDir,
          rollbackRootDir: rollbackRoot,
          gatewayRunningCheck: () => true,
        }),
        /Detén el gateway/,
      );
      assert.match(await readFile(path.join(liveDataDir, "catalog.json"), "utf8"), /"actual"/);

      // 3. Rollback automático si falla comprobación posterior a escritura
      await assert.rejects(
        () => restoreEncryptedBackup({
          backupPath,
          passphrase: TEST_PASS,
          dataDir: liveDataDir,
          rollbackRootDir: rollbackRoot,
          afterWriteHook: async () => {
            throw new Error("fallo simulado post-escritura");
          },
        }),
        /fallo simulado post-escritura/,
      );
      // El estado previo debe haber vuelto intacto
      assert.match(await readFile(path.join(liveDataDir, "catalog.json"), "utf8"), /"actual"/);
      await assert.rejects(() => stat(path.join(liveDataDir, "auth.db")));
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
  });

  it("CLI rechaza pasar passphrase por argumentos y bloquea guardar backups dentro del repositorio git", async () => {
    for (const flag of ["--passphrase", "-p", "--password", "--pass"]) {
      assert.throws(
        () => parseCliArgs(["backup", flag, "secreto", "--output", "/tmp/out.blbak"]),
        /línea de comandos/i,
      );
    }
    await assert.rejects(
      () => assertOutputOutsideGitRepo(path.join(REPO_ROOT, "backups", "prohibido.blbak")),
      /dentro del repositorio git/i,
    );
  });

  it("Docker export/import: falla en cerrado sin || true ni 2>/dev/null y no crea backup ante error de exportación", async () => {
    const exportArgs = buildExportDockerVolumeArgs("bootleague_catalog", "/tmp/dst");
    const importArgs = buildImportDockerVolumeArgs("bootleague_catalog", "/tmp/src", "1000:1000");
    const exportCmd = exportArgs.join(" ");
    const importCmd = importArgs.join(" ");
    assert.equal(exportCmd.includes("|| true"), false, "exportDockerVolume no debe usar || true");
    assert.equal(exportCmd.includes("2>/dev/null"), false, "exportDockerVolume no debe silenciar stderr");
    assert.equal(importCmd.includes("|| true"), false, "importDockerVolume no debe usar || true");
    assert.equal(importCmd.includes("2>/dev/null"), false, "importDockerVolume no debe silenciar stderr");
    assert.match(importCmd, /chown -R 1000:1000 \/dst/);

    const workDir = await mkdtemp(path.join(tmpdir(), "bootleague-docker-exp-fail-"));
    try {
      const { dataDir } = await createSampleState(path.join(workDir, "src"));
      const outputPath = path.join(workDir, "out", "should-not-exist.blbak");
      let running = true;
      let startCalls = 0;

      // Simular fallo de cp al exportar caddy_data -> debe fallar sin crear archivo y reanudar gateway
      await assert.rejects(
        () => runDockerBackup({
          outputPath,
          passphrase: TEST_PASS,
          dockerOps: {
            isContainerRunning: () => running,
            stopContainer: () => { running = false; },
            startContainer: () => {
              running = true;
              startCalls += 1;
            },
            exportVolume: async (vol, dst) => {
              await mkdir(dst, { recursive: true });
              if (vol === "bootleague_catalog") {
                await cp(dataDir, dst, { recursive: true });
                return;
              }
              throw new Error("cp: error de lectura en caddy_data");
            },
            importVolume: async () => {},
          },
        }),
        /cp: error de lectura en caddy_data/,
      );
      assert.equal(running, true, "Debe reanudar gateway en finally tras fallo de exportación");
      assert.equal(startCalls, 1);
      await assert.rejects(() => stat(outputPath), "No debe existir backup tras fallo de exportación");
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
  });

  it("Docker restore: rollback automático de volumen catalog y de caddy_data ante fallos parciales de importación", async () => {
    const workDir = await mkdtemp(path.join(tmpdir(), "bootleague-docker-rb-"));
    try {
      // Estado origen del backup ("v1-backup")
      const backupSrc = await createSampleState(path.join(workDir, "backup-src"));
      const backupPath = path.join(workDir, "backup.blbak");
      await createEncryptedBackup({
        dataDir: backupSrc.dataDir,
        caddyDataDir: backupSrc.caddyDir,
        outputPath: backupPath,
        passphrase: TEST_PASS,
      });

      // Volúmenes "reales" simulados en disco con estado previo ("estado-previo")
      const liveCatalogVol = path.join(workDir, "vol-catalog");
      const liveCaddyVol = path.join(workDir, "vol-caddy");
      const prevState = await createSampleState(path.join(workDir, "prev-seed"));
      await writeFile(
        path.join(prevState.dataDir, "catalog.json"),
        JSON.stringify({ channels: [{ id: "prev-ch", name: "Canal Previo", sources: [] }] }),
        "utf8",
      );
      await writeFile(
        path.join(prevState.caddyDir, "caddy", "certificates", "acme", "cert.key"),
        "PREVIOUS-TLS-KEY",
        "utf8",
      );
      await cp(prevState.dataDir, liveCatalogVol, { recursive: true });
      await cp(prevState.caddyDir, liveCaddyVol, { recursive: true });

      const rollbackRoot = path.join(workDir, "rollbacks");
      const volumeDir = (vol) => (vol === "bootleague_catalog" ? liveCatalogVol : liveCaddyVol);

      const copyIntoVol = async (vol, srcDir) => {
        const target = volumeDir(vol);
        await rm(target, { recursive: true, force: true });
        await mkdir(target, { recursive: true });
        await cp(srcDir, target, { recursive: true });
      };

      // Caso 1: fallo a mitad de importación del volumen catalog (tras corromperlo parcialmente)
      let failFirstCatalogImport = true;
      await assert.rejects(
        () => runDockerRestore({
          backupPath,
          passphrase: TEST_PASS,
          rollbackRootDir: rollbackRoot,
          includeCaddyData: false,
          dockerOps: {
            isContainerRunning: () => false,
            stopContainer: () => {},
            startContainer: () => {},
            exportVolume: async (vol, dst) => {
              await mkdir(dst, { recursive: true });
              await cp(volumeDir(vol), dst, { recursive: true });
            },
            importVolume: async (vol, srcDir, ownerSpec) => {
              if (vol === "bootleague_catalog") assert.equal(ownerSpec, "1000:1000");
              if (vol === "bootleague_catalog" && failFirstCatalogImport) {
                failFirstCatalogImport = false;
                // Simular sobrescritura parcial antes del fallo
                await writeFile(path.join(liveCatalogVol, "catalog.json"), "{CORRUPTO", "utf8");
                throw new Error("fallo a mitad de importación en catalog");
              }
              await copyIntoVol(vol, srcDir);
            },
          },
        }),
        /fallo a mitad de importación en catalog/,
      );
      // El volumen real catalog debe haber vuelto íntegro a "Canal Previo"
      const catalogAfterCase1 = JSON.parse(await readFile(path.join(liveCatalogVol, "catalog.json"), "utf8"));
      assert.equal(catalogAfterCase1.channels[0].name, "Canal Previo");
      assert.equal(verifySqliteIntegrity(path.join(liveCatalogVol, "auth.db")), "ok");

      // Caso 2: catalog se importa bien, pero falla la importación de caddy_data con --include-caddy-data
      let failFirstCaddyImport = true;
      await assert.rejects(
        () => runDockerRestore({
          backupPath,
          passphrase: TEST_PASS,
          rollbackRootDir: rollbackRoot,
          includeCaddyData: true,
          dockerOps: {
            isContainerRunning: () => false,
            stopContainer: () => {},
            startContainer: () => {},
            exportVolume: async (vol, dst) => {
              await mkdir(dst, { recursive: true });
              await cp(volumeDir(vol), dst, { recursive: true });
            },
            importVolume: async (vol, srcDir) => {
              if (vol === "bootleague_caddy_data" && failFirstCaddyImport) {
                failFirstCaddyImport = false;
                await writeFile(
                  path.join(liveCaddyVol, "caddy", "certificates", "acme", "cert.key"),
                  "CORRUPTED-HALF-IMPORT",
                  "utf8",
                );
                throw new Error("fallo a mitad de importación en caddy_data");
              }
              await copyIntoVol(vol, srcDir);
            },
          },
        }),
        /fallo a mitad de importación en caddy_data/,
      );
      // AMBOS volúmenes reales (catalog y caddy_data) deben haber vuelto a su estado previo exacto
      const catalogAfterCase2 = JSON.parse(await readFile(path.join(liveCatalogVol, "catalog.json"), "utf8"));
      assert.equal(catalogAfterCase2.channels[0].name, "Canal Previo");
      const caddyKeyAfterCase2 = await readFile(
        path.join(liveCaddyVol, "caddy", "certificates", "acme", "cert.key"),
        "utf8",
      );
      assert.equal(caddyKeyAfterCase2, "PREVIOUS-TLS-KEY");

      // Caso 3 (camino feliz): restauración Docker completa con --include-caddy-data y verificación post-importación
      const okRestore = await runDockerRestore({
        backupPath,
        passphrase: TEST_PASS,
        rollbackRootDir: rollbackRoot,
        includeCaddyData: true,
        dockerOps: {
          isContainerRunning: () => false,
          stopContainer: () => {},
          startContainer: () => {},
          exportVolume: async (vol, dst) => {
            await mkdir(dst, { recursive: true });
            await cp(volumeDir(vol), dst, { recursive: true });
          },
          importVolume: async (vol, srcDir) => {
            await copyIntoVol(vol, srcDir);
          },
        },
      });
      assert.equal(okRestore.sqliteIntegrity, "ok");
      assert.equal(okRestore.restoredCaddyData, true);
      const catalogAfterOk = JSON.parse(await readFile(path.join(liveCatalogVol, "catalog.json"), "utf8"));
      assert.equal(catalogAfterOk.channels[0].name, "Canal Prueba");
      const caddyKeyAfterOk = await readFile(
        path.join(liveCaddyVol, "caddy", "certificates", "acme", "cert.key"),
        "utf8",
      );
      assert.match(caddyKeyAfterOk, /TEST-KEY/);
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
  });

  it("docs/runbook-familia.md cubre todos los procedimientos operativos, advertencias y cero U+2014", async () => {
    const runbook = await readFile(path.join(REPO_ROOT, "docs", "runbook-familia.md"), "utf8");
    assert.equal(runbook.includes("\u2014"), false, "runbook-familia.md no debe contener U+2014");
    assert.doesNotMatch(runbook, /msi-jesus/i);
    assert.match(runbook, /Docker Desktop/);
    assert.match(runbook, /DuckDNS/);
    assert.match(runbook, /Gluetun|NordVPN/);
    assert.match(runbook, /kill[- ]switch/i);
    assert.match(runbook, /Revocaci/i);
    assert.match(runbook, /backup-ops\.mjs/);
    assert.match(runbook, /caddy_data/);
    assert.match(runbook, /health\/ready/);
    assert.match(runbook, /health\/live/);
  });
});
