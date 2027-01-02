import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const skipDirs = new Set(["node_modules", "dist", ".git", "fixtures", "coverage", "third_party"]);
const textExt = new Set([".ts", ".js", ".mjs", ".css", ".html", ".md", ".yml", ".yaml", ".json", ".svg", ".webmanifest", ".sh"]);

// SHA-256 en minúsculas del identificador heredado que nunca debe reaparecer en el repositorio.
const BLOCKED_ID_SHA256 = "6336f16d2f161e658cd38befdf688c40dfa1db54a7f78fc94403bdf55ce7ed8f";
const HEX_40_RE = /\b[0-9a-fA-F]{40}\b/g;

function sha256Hex(value: string): string {
  return createHash("sha256").update(value.toLowerCase(), "utf8").digest("hex");
}

describe("higiene", () => {
  it("no hay raya larga ni el identificador filtrado en el árbol de texto", () => {
    const hits: string[] = [];
    walk(root, (file, text) => {
      if (text.includes("\u2014")) hits.push(`raya larga en ${path.relative(root, file)}`);
      for (const match of text.matchAll(HEX_40_RE)) {
        if (sha256Hex(match[0]) === BLOCKED_ID_SHA256) {
          hits.push(`identificador filtrado en ${path.relative(root, file)}`);
          break;
        }
      }
    });
    assert.deepEqual(hits, []);
  });
});

function walk(dir: string, visit: (file: string, text: string) => void) {
  for (const entry of readdirSync(dir)) {
    if (skipDirs.has(entry)) continue;
    const full = path.join(dir, entry);
    const info = statSync(full);
    if (info.isDirectory()) {
      walk(full, visit);
      continue;
    }
    if (!textExt.has(path.extname(full))) continue;
    if (full.endsWith("package-lock.json")) continue;
    visit(full, readFileSync(full, "utf8"));
  }
}
