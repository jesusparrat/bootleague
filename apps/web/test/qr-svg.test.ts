import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { encodeQr, QR_QUIET_ZONE, qrSvg } from "../src/qr-svg.ts";

const FINDER = [
  [1, 1, 1, 1, 1, 1, 1],
  [1, 0, 0, 0, 0, 0, 1],
  [1, 0, 1, 1, 1, 0, 1],
  [1, 0, 1, 1, 1, 0, 1],
  [1, 0, 1, 1, 1, 0, 1],
  [1, 0, 0, 0, 0, 0, 1],
  [1, 1, 1, 1, 1, 1, 1],
];

function parseSvgGrid(svg: string): { dim: number; size: number; dark: boolean[][] } {
  assert.match(svg, /^<svg[\s>]/);
  assert.match(svg, /<\/svg>$/);
  const view = svg.match(/viewBox="0 0 (\d+) (\d+)"/);
  assert.ok(view);
  const dim = Number(view[1]);
  assert.equal(Number(view[2]), dim);
  const size = dim - QR_QUIET_ZONE * 2;
  const dark = Array.from({ length: dim }, () => Array<boolean>(dim).fill(false));
  for (const match of svg.matchAll(/<rect x="(\d+)" y="(\d+)" width="1" height="1"\/>/g)) {
    dark[Number(match[2])][Number(match[1])] = true;
  }
  return { dim, size, dark };
}

function assertFinder(dark: boolean[][], originRow: number, originCol: number): void {
  for (let r = 0; r < 7; r++) {
    for (let c = 0; c < 7; c++) {
      assert.equal(dark[originRow + r][originCol + c], FINDER[r][c] === 1);
    }
  }
}

describe("generador QR SVG local", () => {
  it("pinta finder patterns, quiet zone y fondo blanco en una URL corta", () => {
    const url = "http://127.0.0.1/?pair=123456";
    const svg = qrSvg(url);
    const { dim, size, dark } = parseSvgGrid(svg);
    assert.equal(size, 21 + 4 * (encodeQr(url).version - 1));
    assert.ok(size >= 21 && size <= 57);
    assert.equal((size - 17) % 4, 0);
    assert.match(svg, /fill="#ffffff"/);
    assert.match(svg, /fill="#101113"/);
    assert.doesNotMatch(svg, /https?:\/\/[^"']*qrserver|googleapis|cdn\./i);

    for (let i = 0; i < dim; i++) {
      for (let q = 0; q < QR_QUIET_ZONE; q++) {
        assert.equal(dark[q][i], false);
        assert.equal(dark[dim - 1 - q][i], false);
        assert.equal(dark[i][q], false);
        assert.equal(dark[i][dim - 1 - q], false);
      }
    }

    const q = QR_QUIET_ZONE;
    assertFinder(dark, q, q);
    assertFinder(dark, q, q + size - 7);
    assertFinder(dark, q + size - 7, q);
  });

  it("elige una versión mayor para URLs largas y mantiene dimensiones válidas", () => {
    const shortUrl = "http://a/?pair=1";
    const longUrl = `https://msi-jesus.tailba89b3.ts.net/?pair=${"A".repeat(80)}`;
    const short = encodeQr(shortUrl);
    const long = encodeQr(longUrl);
    assert.ok(short.version >= 1 && short.version <= 10);
    assert.ok(long.version >= 1 && long.version <= 10);
    assert.ok(long.version > short.version);
    assert.equal(short.size, 21 + 4 * (short.version - 1));
    assert.equal(long.size, 21 + 4 * (long.version - 1));
    assert.equal(short.modules.length, short.size);
    assert.equal(long.modules[0].length, long.size);

    const svg = qrSvg(longUrl);
    const parsed = parseSvgGrid(svg);
    assert.equal(parsed.size, long.size);
    assert.equal(parsed.dim, long.size + QR_QUIET_ZONE * 2);
  });

  it("cubre la URL de Tailscale de ejemplo en versión 10 o menos", () => {
    const url = "https://msi-jesus.tailba89b3.ts.net/?pair=XXXX-XXXX";
    const matrix = encodeQr(url);
    assert.ok(matrix.version >= 1 && matrix.version <= 10);
    assert.ok(matrix.ecc === "L" || matrix.ecc === "M");
    const svg = qrSvg(url);
    assert.match(svg, /role="img"/);
    assert.ok(svg.includes("<rect"));
  });
});
