import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import type { M3uSourceRecord, M3uSourceRefreshStatus } from "@bootleague/domain";
import { HttpError } from "./errors.ts";
import { log } from "./log.ts";

export const MAX_M3U_SOURCES = 20;
export const MIN_M3U_REFRESH_INTERVAL_MINUTES = 15;
export const MAX_M3U_REFRESH_INTERVAL_MINUTES = 10_080;
export const MAX_M3U_SOURCE_NAME_LEN = 80;
export const MAX_M3U_SOURCE_GROUPS = 50;
export const MAX_M3U_SOURCE_GROUP_LEN = 60;

type StoredFile = {
  version: 1;
  sources: M3uSourceRecord[];
};

export type M3uSourcesStore = {
  read(): Promise<M3uSourceRecord[]>;
  change<T>(
    fn: (sources: M3uSourceRecord[]) => Promise<{ sources: M3uSourceRecord[]; value: T }> | { sources: M3uSourceRecord[]; value: T },
  ): Promise<T>;
};

export function defaultM3uSourcesPath(catalogPath: string): string {
  return path.join(path.dirname(catalogPath), "m3u-sources.json");
}

export function validateM3uSourceUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) throw new HttpError(400, "La URL de la fuente M3U es obligatoria.");
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new HttpError(400, "La URL de la fuente M3U no es válida.");
  }
  if (parsed.username !== "" || parsed.password !== "") {
    throw new HttpError(400, "No se permiten credenciales en la URL.");
  }
  if (parsed.protocol !== "https:") {
    throw new HttpError(400, "La URL de la fuente M3U tiene que usar https://.");
  }
  if (!parsed.hostname) {
    throw new HttpError(400, "La URL de la fuente M3U no tiene un host válido.");
  }
  return parsed.toString();
}

export function sanitizeM3uSourceGroups(groups?: readonly string[]): string[] {
  if (!groups) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of groups) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    if (trimmed.length > MAX_M3U_SOURCE_GROUP_LEN) {
      throw new HttpError(400, `Cada grupo admite como máximo ${MAX_M3U_SOURCE_GROUP_LEN} caracteres.`);
    }
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  if (out.length > MAX_M3U_SOURCE_GROUPS) {
    throw new HttpError(400, `Demasiados grupos en el filtro (máximo ${MAX_M3U_SOURCE_GROUPS}).`);
  }
  return out;
}

export function validateRefreshIntervalMinutes(value: number | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "number" || !Number.isInteger(value)) {
    throw new HttpError(400, "El intervalo de actualización tiene que ser un número entero de minutos.");
  }
  if (value < MIN_M3U_REFRESH_INTERVAL_MINUTES || value > MAX_M3U_REFRESH_INTERVAL_MINUTES) {
    throw new HttpError(
      400,
      `El intervalo de actualización debe estar entre ${MIN_M3U_REFRESH_INTERVAL_MINUTES} y ${MAX_M3U_REFRESH_INTERVAL_MINUTES} minutos.`,
    );
  }
  return value;
}

function emptyFile(): StoredFile {
  return { version: 1, sources: [] };
}

function isStatus(value: unknown): value is M3uSourceRefreshStatus {
  return value === "never" || value === "ok" || value === "error";
}

function parseSourceRecord(value: unknown): M3uSourceRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Fuente M3U no válida en disco.");
  }
  const r = value as Record<string, unknown>;
  if (typeof r.id !== "string" || !r.id) throw new Error("Falta id en fuente M3U.");
  if (typeof r.name !== "string" || !r.name.trim()) throw new Error("Falta name en fuente M3U.");
  if (typeof r.url !== "string" || !r.url.trim()) throw new Error("Falta url en fuente M3U.");
  if (!isStatus(r.lastStatus)) throw new Error("lastStatus no válido en fuente M3U.");

  const groups = Array.isArray(r.groups)
    ? r.groups.filter((item): item is string => typeof item === "string").map((g) => g.trim()).filter(Boolean)
    : [];

  const refreshIntervalMinutes =
    typeof r.refreshIntervalMinutes === "number" && Number.isInteger(r.refreshIntervalMinutes)
      ? r.refreshIntervalMinutes
      : null;

  return {
    id: r.id,
    name: r.name.trim().slice(0, MAX_M3U_SOURCE_NAME_LEN),
    url: r.url,
    groups,
    refreshIntervalMinutes,
    lastRefreshedAt: typeof r.lastRefreshedAt === "string" ? r.lastRefreshedAt : null,
    lastStatus: r.lastStatus,
    lastError: typeof r.lastError === "string" ? r.lastError : null,
    lastAddedChannels: typeof r.lastAddedChannels === "number" && Number.isInteger(r.lastAddedChannels) ? r.lastAddedChannels : 0,
    lastAddedSources: typeof r.lastAddedSources === "number" && Number.isInteger(r.lastAddedSources) ? r.lastAddedSources : 0,
    lastSkipped: typeof r.lastSkipped === "number" && Number.isInteger(r.lastSkipped) ? r.lastSkipped : 0,
    createdAt: typeof r.createdAt === "string" ? r.createdAt : new Date(0).toISOString(),
    updatedAt: typeof r.updatedAt === "string" ? r.updatedAt : new Date(0).toISOString(),
  };
}

function parseStoredFile(value: unknown): StoredFile {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Archivo m3u-sources.json no válido.");
  }
  const record = value as Record<string, unknown>;
  if (record.version !== 1 || !Array.isArray(record.sources)) {
    throw new Error("Versión o estructura no válida en m3u-sources.json.");
  }
  return {
    version: 1,
    sources: record.sources.map(parseSourceRecord),
  };
}

export function createM3uSourcesStore(filePath: string): M3uSourcesStore {
  const backupPath = `${filePath}.bak`;
  let tail: Promise<void> = Promise.resolve();

  async function readJsonFile(target: string): Promise<StoredFile> {
    const text = await readFile(target, "utf8");
    return parseStoredFile(JSON.parse(text) as unknown);
  }

  async function atomicWrite(target: string, content: string): Promise<void> {
    await mkdir(path.dirname(target), { recursive: true });
    const tmp = `${target}.${process.pid}.${randomUUID()}.tmp`;
    await writeFile(tmp, content);
    await rename(tmp, target);
  }

  async function recoverFromBackup(reason: string): Promise<StoredFile | null> {
    try {
      const recovered = await readJsonFile(backupPath);
      await atomicWrite(filePath, `${JSON.stringify(recovered, null, 2)}\n`);
      log("warn", "fuentes m3u recuperadas desde copia .bak", { reason });
      return recovered;
    } catch {
      return null;
    }
  }

  async function readFileSafe(): Promise<StoredFile> {
    try {
      return await readJsonFile(filePath);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT") {
        const recovered = await recoverFromBackup("missing");
        return recovered ?? emptyFile();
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
      parseStoredFile(JSON.parse(existingText) as unknown);
    } catch {
      // No sobrescribir un .bak válido con un archivo principal corrupto.
      return;
    }
    await atomicWrite(backupPath, existingText);
  }

  async function write(sources: M3uSourceRecord[]): Promise<void> {
    await backupCurrent();
    const payload: StoredFile = { version: 1, sources };
    await atomicWrite(filePath, `${JSON.stringify(payload, null, 2)}\n`);
  }

  return {
    async read() {
      const file = await readFileSafe();
      return file.sources;
    },
    change(fn) {
      const run = tail.then(async () => {
        const current = (await readFileSafe()).sources;
        const result = await fn(current);
        await write(result.sources);
        return result.value;
      });
      tail = run.then(() => undefined, () => undefined);
      return run;
    },
  };
}
