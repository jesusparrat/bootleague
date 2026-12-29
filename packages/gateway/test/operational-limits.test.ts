import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import { loadConfig } from "../src/config.ts";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const TOKEN = "test-bootleague-token-pr110-123456";

describe("PR #110: limites operativos y .gitignore de ficheros .env", () => {
  it("loadConfig usa 20 por defecto en INVITE_IP_RATE_LIMIT y mantiene 5 en INVITE_TOKEN_RATE_LIMIT y 72 h TTL", () => {
    const cfg = loadConfig({ BOOTLEAGUE_TOKEN: TOKEN, NODE_ENV: "test" });
    assert.equal(cfg.inviteIpRateLimit, 20);
    assert.equal(cfg.inviteTokenRateLimit, 5);
    assert.equal(cfg.inviteTtlHours, 72);
    assert.equal(cfg.maxViewers, 10);
  });

  it("INVITE_IP_RATE_LIMIT acepta enteros positivos y rechaza valores no validos", () => {
    assert.equal(loadConfig({ BOOTLEAGUE_TOKEN: TOKEN, INVITE_IP_RATE_LIMIT: "1" }).inviteIpRateLimit, 1);
    assert.equal(loadConfig({ BOOTLEAGUE_TOKEN: TOKEN, INVITE_IP_RATE_LIMIT: "20" }).inviteIpRateLimit, 20);
    assert.equal(loadConfig({ BOOTLEAGUE_TOKEN: TOKEN, INVITE_IP_RATE_LIMIT: "40" }).inviteIpRateLimit, 40);

    for (const invalid of ["0", "-1", "1.5", "abc", "Infinity"]) {
      assert.throws(
        () => loadConfig({ BOOTLEAGUE_TOKEN: TOKEN, INVITE_IP_RATE_LIMIT: invalid }),
        /Límite numérico no válido/,
        `Debe rechazar INVITE_IP_RATE_LIMIT=${invalid}`,
      );
    }
  });

  it("MAX_VIEWERS_PER_SESSION acepta 1..20 y rechaza valores por encima de 20 o no validos", () => {
    for (const valid of ["1", "10", "15", "20"]) {
      assert.equal(
        loadConfig({ BOOTLEAGUE_TOKEN: TOKEN, MAX_VIEWERS_PER_SESSION: valid }).maxViewers,
        Number(valid),
      );
    }

    for (const invalid of ["0", "-1", "21", "100", "1.5", "abc", "Infinity"]) {
      assert.throws(
        () => loadConfig({ BOOTLEAGUE_TOKEN: TOKEN, MAX_VIEWERS_PER_SESSION: invalid }),
        /Límite numérico no válido/,
        `Debe rechazar MAX_VIEWERS_PER_SESSION=${invalid}`,
      );
    }
  });

  it(".gitignore ignora .env y .env.* pero conserva .env.example y .env.*.example", async () => {
    const gitignore = await readFile(path.join(REPO_ROOT, ".gitignore"), "utf8");
    const lines = gitignore.split(/\r?\n/).map((line) => line.trim());
    assert.ok(lines.includes(".env"));
    assert.ok(lines.includes(".env.*"));
    assert.ok(lines.includes("!.env.example"));
    assert.ok(lines.includes("!.env.*.example"));
    assert.ok(lines.indexOf(".env.*") < lines.indexOf("!.env.example"));
    assert.ok(lines.indexOf(".env.*") < lines.indexOf("!.env.*.example"));
  });
});
