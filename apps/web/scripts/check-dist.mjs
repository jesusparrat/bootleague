/* global console, process */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const distDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../dist");

function collectFiles(dir) {
  const results = [];
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    const info = statSync(full);
    if (info.isDirectory()) {
      results.push(...collectFiles(full));
    } else {
      results.push(full);
    }
  }
  return results;
}

const files = collectFiles(distDir);
const mapFiles = files.filter((file) => file.toLowerCase().endsWith(".map"));
if (mapFiles.length > 0) {
  console.error("Source maps encontrados en dist/:", mapFiles.map((f) => path.relative(distDir, f)));
  process.exit(1);
}

const robotsPath = path.join(distDir, "robots.txt");
const robotsText = readFileSync(robotsPath, "utf8");
if (!/Disallow:\s*\//i.test(robotsText)) {
  console.error("dist/robots.txt debe incluir Disallow: /");
  process.exit(1);
}

const indexHtml = readFileSync(path.join(distDir, "index.html"), "utf8");
const forbidden = /\b(?:f[uú]tbol|canales|agenda|admin|m3u)\b/i;
const match = forbidden.exec(indexHtml);
if (match) {
  console.error(`dist/index.html contiene texto prohibido en portada anónima: "${match[0]}"`);
  process.exit(1);
}

const authDir = path.join(distDir, "assets", "app");
const authJs = files.filter((file) => file.startsWith(`${authDir}${path.sep}`) && file.endsWith(".js"));
if (authJs.length === 0) {
  console.error("Faltan chunks autenticados en dist/assets/app/");
  process.exit(1);
}

const publicChunkForbidden = /\bAgenda\b|\bAdmin\b|Fútbol|Futbol|\.m3u/;
const publicJs = files.filter((file) => {
  if (!file.endsWith(".js")) return false;
  if (file.startsWith(`${authDir}${path.sep}`)) return false;
  return true;
});
for (const file of publicJs) {
  const text = readFileSync(file, "utf8");
  const hit = publicChunkForbidden.exec(text);
  if (hit) {
    console.error(
      `Chunk servible sin sesión ${path.relative(distDir, file)} contiene texto autenticado: "${hit[0]}"`,
    );
    process.exit(1);
  }
}

console.log(
  `check-dist ok (${files.length} archivos, 0 source maps, portada neutra, robots.txt, ${authJs.length} chunks autenticados)`,
);
