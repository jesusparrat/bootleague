import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { emptyCatalog, parseCatalog, type Catalog } from "@bootleague/domain";
import { log } from "./log.ts";

export type CatalogStore = {
  read(): Promise<Catalog>;
  change<T>(fn: (catalog: Catalog) => Promise<{ catalog: Catalog; value: T }> | { catalog: Catalog; value: T }): Promise<T>;
};

export function createCatalogStore(filePath: string): CatalogStore {
  const backupPath = `${filePath}.bak`;
  let tail: Promise<void> = Promise.resolve();

  async function readJsonFile(target: string): Promise<Catalog> {
    const text = await readFile(target, "utf8");
    return parseCatalog(JSON.parse(text) as unknown);
  }

  async function atomicWrite(target: string, content: string): Promise<void> {
    await mkdir(path.dirname(target), { recursive: true });
    const tmp = `${target}.${process.pid}.${randomUUID()}.tmp`;
    await writeFile(tmp, content);
    await rename(tmp, target);
  }

  async function recoverFromBackup(reason: string): Promise<Catalog | null> {
    try {
      const recovered = await readJsonFile(backupPath);
      await atomicWrite(filePath, `${JSON.stringify(recovered, null, 2)}\n`);
      log("warn", "catálogo recuperado desde copia .bak", { reason });
      return recovered;
    } catch {
      return null;
    }
  }

  async function read(): Promise<Catalog> {
    try {
      return await readJsonFile(filePath);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT") {
        const recovered = await recoverFromBackup("missing");
        return recovered ?? emptyCatalog();
      }
      const recovered = await recoverFromBackup(error instanceof Error ? error.message : "corrupt");
      if (recovered) return recovered;
      throw error;
    }
  }

  async function backupCurrent(): Promise<void> {
    let existingText: string;
    try {
      existingText = await readFile(filePath, "utf8");
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT") return;
      throw error;
    }
    try {
      parseCatalog(JSON.parse(existingText) as unknown);
    } catch {
      // No sobrescribir un .bak válido con un archivo principal corrupto.
      return;
    }
    await atomicWrite(backupPath, existingText);
  }

  async function write(catalog: Catalog): Promise<void> {
    await backupCurrent();
    await atomicWrite(filePath, `${JSON.stringify(catalog, null, 2)}\n`);
  }

  return {
    read,
    change(fn) {
      const run = tail.then(async () => {
        const current = await read();
        const result = await fn(current);
        if (result.catalog === current) {
          return result.value;
        }
        await write(parseCatalog(result.catalog));
        return result.value;
      });
      tail = run.then(() => undefined, () => undefined);
      return run;
    },
  };
}
