import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const css = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");

const PALETTES = [
  "noche-britanica",
  "oled-puro",
  "pizarra-nocturna",
  "dia-de-grada",
  "papel-deportivo",
  "nube-fria",
] as const;

type Rgb = [number, number, number];
type Rgba = [number, number, number, number];

function parseHex(value: string): Rgb {
  const clean = value.trim().replace(/^#/, "");
  if (clean.length === 3) {
    return [
      Number.parseInt(clean[0]! + clean[0]!, 16),
      Number.parseInt(clean[1]! + clean[1]!, 16),
      Number.parseInt(clean[2]! + clean[2]!, 16),
    ];
  }
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
}

function parseColor(value: string): Rgba {
  const trimmed = value.trim();
  const rgbaMatch = trimmed.match(
    /^rgba?\(\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)(?:\s*,\s*([0-9.]+))?\s*\)$/i,
  );
  if (rgbaMatch) {
    return [
      Number.parseFloat(rgbaMatch[1]!),
      Number.parseFloat(rgbaMatch[2]!),
      Number.parseFloat(rgbaMatch[3]!),
      rgbaMatch[4] !== undefined ? Number.parseFloat(rgbaMatch[4]) : 1,
    ];
  }
  const [r, g, b] = parseHex(trimmed);
  return [r, g, b, 1];
}

function compositeOver(fgValue: string, bgValue: string): Rgb {
  const [fr, fg, fb, fa] = parseColor(fgValue);
  const [br, bg, bb] = parseColor(bgValue);
  return [
    fr * fa + br * (1 - fa),
    fg * fa + bg * (1 - fa),
    fb * fa + bb * (1 - fa),
  ];
}

function relativeLuminance([r, g, b]: Rgb): number {
  const toLinear = (channel: number) => {
    const s = channel / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

function contrastRatio(fgValue: string, bgValue: string): number {
  const bg = parseColor(bgValue);
  const bgRgb: Rgb = [bg[0], bg[1], bg[2]];
  const fgRgb = compositeOver(fgValue, bgValue);
  const lumA = relativeLuminance(fgRgb);
  const lumB = relativeLuminance(bgRgb);
  const light = Math.max(lumA, lumB);
  const dark = Math.min(lumA, lumB);
  return (light + 0.05) / (dark + 0.05);
}

function extractPaletteTokens(paletteId: string): Map<string, string> {
  const marker = `:root[data-palette="${paletteId}"]`;
  const startIdx = css.indexOf(marker);
  assert.ok(startIdx >= 0, `No se encontró el bloque CSS de ${paletteId}`);
  const openIdx = css.indexOf("{", startIdx);
  const closeIdx = css.indexOf("}", openIdx);
  assert.ok(openIdx >= 0 && closeIdx > openIdx, `Bloque CSS inválido para ${paletteId}`);
  const body = css.slice(openIdx + 1, closeIdx);
  const map = new Map<string, string>();
  for (const match of body.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
    map.set(match[1]!, match[2]!.trim());
  }
  return map;
}

const baseTokens = extractPaletteTokens("noche-britanica");

function token(map: Map<string, string>, key: string): string {
  const raw = map.get(key) ?? baseTokens.get(key);
  assert.ok(raw, `Falta token ${key}`);
  if (raw.startsWith("var(")) {
    const inner = raw.slice(4, -1).trim();
    return token(map, inner);
  }
  return raw;
}

describe("contraste WCAG AA en los 6 temas", () => {
  for (const paletteId of PALETTES) {
    it(`${paletteId} cumple contraste AA en texto, botones, bordes funcionales, foco y acentos`, () => {
      const tokens = extractPaletteTokens(paletteId);
      const bg = token(tokens, "--bg");
      const glassBase = token(tokens, "--glass-base");
      const ink = token(tokens, "--ink");
      const ink2 = token(tokens, "--ink-2");
      const ink3 = token(tokens, "--ink-3");
      const lineStrong = token(tokens, "--line-strong");
      const primary = token(tokens, "--primary");
      const secondary = token(tokens, "--secondary");
      const logoAccent = token(tokens, "--logo-accent");
      const onPrimary = token(tokens, "--on-primary");
      const onFlag = token(tokens, "--on-flag");

      // Texto principal y secundario sobre fondo y superficie (>= 4.5:1)
      for (const [name, fg, surface] of [
        ["ink/bg", ink, bg],
        ["ink/glass", ink, glassBase],
        ["ink-2/bg", ink2, bg],
        ["ink-2/glass", ink2, glassBase],
        ["ink-3/bg", ink3, bg],
        ["ink-3/glass", ink3, glassBase],
        ["on-primary/primary", onPrimary, primary],
        ["on-flag/secondary", onFlag, secondary],
      ] as const) {
        const ratio = contrastRatio(fg, surface);
        assert.ok(
          ratio >= 4.5,
          `${paletteId}: ${name} (${fg} sobre ${surface}) tiene contraste ${ratio.toFixed(2)}:1 (< 4.5:1)`,
        );
      }

      // Acentos semánticos, logo, bordes funcionales (--line-strong) y foco (--primary) (>= 3:1)
      for (const [name, fg, surface] of [
        ["primary/bg", primary, bg],
        ["primary/glass", primary, glassBase],
        ["secondary/bg", secondary, bg],
        ["secondary/glass", secondary, glassBase],
        ["logo-accent/glass", logoAccent, glassBase],
        ["line-strong/bg", lineStrong, bg],
        ["line-strong/glass", lineStrong, glassBase],
        ["focus(primary)/bg", primary, bg],
        ["focus(primary)/glass", primary, glassBase],
        ["tier-ok/bg", token(tokens, "--tier-ok"), bg],
        ["tier-warn/bg", token(tokens, "--tier-warn"), bg],
        ["tier-idle/bg", token(tokens, "--tier-idle"), bg],
        ["tier-bad/bg", token(tokens, "--tier-bad"), bg],
      ] as const) {
        const ratio = contrastRatio(fg, surface);
        assert.ok(
          ratio >= 3,
          `${paletteId}: ${name} (${fg} sobre ${surface}) tiene contraste ${ratio.toFixed(2)}:1 (< 3:1)`,
        );
      }
    });
  }
});
