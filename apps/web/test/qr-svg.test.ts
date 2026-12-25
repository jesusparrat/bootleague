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

const ALIGNMENT_POS: readonly (readonly number[])[] = [
  [],
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
  [6, 28, 50],
];

const ALIGNMENT_PATTERN = [
  [1, 1, 1, 1, 1],
  [1, 0, 0, 0, 1],
  [1, 0, 1, 0, 1],
  [1, 0, 0, 0, 1],
  [1, 1, 1, 1, 1],
];

const ECC_PER_BLOCK = {
  L: [-1, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18],
  M: [-1, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26],
} as const;
const ECC_BLOCKS = {
  L: [-1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4],
  M: [-1, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5],
} as const;

function rowsOf(modules: boolean[][]): string[] {
  return modules.map((row) => row.map((cell) => (cell ? "1" : "0")).join(""));
}

function readFormatCopy(modules: boolean[][], copy: "split" | "near"): number[] {
  const size = modules.length;
  const bits: number[] = [];
  for (let i = 0; i < 15; i++) {
    let dark = false;
    if (copy === "split") {
      if (i < 6) dark = modules[i][8];
      else if (i < 8) dark = modules[i + 1][8];
      else dark = modules[size - 15 + i][8];
    } else if (i < 8) dark = modules[8][size - 1 - i];
    else if (i < 9) dark = modules[8][7];
    else dark = modules[8][14 - i];
    bits.push(dark ? 1 : 0);
  }
  return bits;
}

function formatValue(bits: number[]): number {
  let value = 0;
  for (let i = 0; i < 15; i++) value |= bits[i] << i;
  return value;
}

function bchFormatOk(masked: number): boolean {
  const raw = masked ^ 0x5412;
  let rem = raw;
  for (let i = 14; i >= 10; i--) {
    if (((rem >>> i) & 1) !== 0) rem ^= 0x537 << (i - 10);
  }
  return (rem & 0x3ff) === 0;
}

function maskBit(mask: number, row: number, col: number): boolean {
  switch (mask) {
    case 0: return (row + col) % 2 === 0;
    case 1: return row % 2 === 0;
    case 2: return col % 3 === 0;
    case 3: return (row + col) % 3 === 0;
    case 4: return (Math.floor(row / 2) + Math.floor(col / 3)) % 2 === 0;
    case 5: return ((row * col) % 2) + ((row * col) % 3) === 0;
    case 6: return (((row * col) % 2) + ((row * col) % 3)) % 2 === 0;
    default: return (((row + col) % 2) + ((row * col) % 3)) % 2 === 0;
  }
}

function reservedMap(version: number): boolean[][] {
  const size = 21 + 4 * (version - 1);
  const reserved = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  const markFinder = (row: number, col: number) => {
    for (let r = -1; r <= 7; r++) {
      for (let c = -1; c <= 7; c++) {
        const rr = row + r;
        const cc = col + c;
        if (rr < 0 || cc < 0 || rr >= size || cc >= size) continue;
        reserved[rr][cc] = true;
      }
    }
  };
  markFinder(0, 0);
  markFinder(0, size - 7);
  markFinder(size - 7, 0);
  for (let i = 0; i < size; i++) {
    reserved[6][i] = true;
    reserved[i][6] = true;
  }
  const positions = ALIGNMENT_POS[version];
  const last = positions.length - 1;
  for (let i = 0; i < positions.length; i++) {
    for (let j = 0; j < positions.length; j++) {
      if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) continue;
      for (let r = -2; r <= 2; r++) {
        for (let c = -2; c <= 2; c++) reserved[positions[i] + r][positions[j] + c] = true;
      }
    }
  }
  reserved[size - 8][8] = true;
  for (let i = 0; i < 9; i++) {
    reserved[8][i] = true;
    reserved[i][8] = true;
  }
  for (let i = 0; i < 8; i++) {
    reserved[8][size - 1 - i] = true;
    reserved[size - 1 - i][8] = true;
  }
  if (version >= 7) {
    for (let i = 0; i < 6; i++) {
      for (let j = 0; j < 3; j++) {
        reserved[size - 11 + j][i] = true;
        reserved[i][size - 11 + j] = true;
      }
    }
  }
  return reserved;
}

function decodeBytePayload(modules: boolean[][], version: number): string {
  const split = readFormatCopy(modules, "split");
  const near = readFormatCopy(modules, "near");
  assert.deepEqual(split, near);
  const masked = formatValue(split);
  assert.equal(bchFormatOk(masked), true);
  const data = (masked ^ 0x5412) >>> 10;
  const eccBits = data >>> 3;
  const mask = data & 7;
  const ecc = eccBits === 0b01 ? "L" : eccBits === 0b00 ? "M" : null;
  assert.ok(ecc === "L" || ecc === "M");

  const reserved = reservedMap(version);
  const size = modules.length;
  const bits: number[] = [];
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert++) {
      for (let j = 0; j < 2; j++) {
        const col = right - j;
        const upward = ((right + 1) & 2) === 0;
        const row = upward ? size - 1 - vert : vert;
        if (reserved[row][col]) continue;
        let dark = modules[row][col];
        if (maskBit(mask, row, col)) dark = !dark;
        bits.push(dark ? 1 : 0);
      }
    }
  }
  const codewords: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) {
    let value = 0;
    for (let j = 0; j < 8; j++) value = (value << 1) | bits[i + j];
    codewords.push(value);
  }
  const numBlocks = ECC_BLOCKS[ecc][version];
  const eccLen = ECC_PER_BLOCK[ecc][version];
  let raw = (16 * version + 128) * version + 64;
  if (version >= 2) {
    const numAlign = Math.floor(version / 7) + 2;
    raw -= (25 * numAlign - 10) * numAlign - 55;
    if (version >= 7) raw -= 36;
  }
  const rawCw = Math.floor(raw / 8);
  const numShort = numBlocks - (rawCw % numBlocks);
  const shortData = Math.floor(rawCw / numBlocks) - eccLen;
  const blocks = Array.from({ length: numBlocks }, (_, i) => Array<number>(shortData + (i < numShort ? 0 : 1)).fill(0));
  let idx = 0;
  for (let i = 0; i < shortData + 1; i++) {
    for (let b = 0; b < numBlocks; b++) {
      if (i < blocks[b].length) blocks[b][i] = codewords[idx++];
    }
  }
  const dataBits: number[] = [];
  for (const byte of blocks.flat()) {
    for (let i = 7; i >= 0; i--) dataBits.push((byte >>> i) & 1);
  }
  let p = 0;
  const take = (n: number) => {
    let value = 0;
    for (let i = 0; i < n; i++) value = (value << 1) | dataBits[p++];
    return value;
  };
  assert.equal(take(4), 0b0100);
  const len = take(version <= 9 ? 8 : 16);
  const bytes = Array.from({ length: len }, () => take(8));
  return new TextDecoder().decode(Uint8Array.from(bytes));
}

function assertAlignment(modules: boolean[][], version: number): void {
  const positions = ALIGNMENT_POS[version];
  const last = positions.length - 1;
  for (let i = 0; i < positions.length; i++) {
    for (let j = 0; j < positions.length; j++) {
      if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) continue;
      const row = positions[i];
      const col = positions[j];
      for (let r = 0; r < 5; r++) {
        for (let c = 0; c < 5; c++) {
          assert.equal(
            modules[row - 2 + r][col - 2 + c],
            ALIGNMENT_PATTERN[r][c] === 1,
            `alineación v${version} en (${row},${col})`,
          );
        }
      }
    }
  }
}

const REF_V1_M = [
  "111111101000001111111",
  "100000100011001000001",
  "101110101100101011101",
  "101110100111101011101",
  "101110100000101011101",
  "100000101100001000001",
  "111111101010101111111",
  "000000000001000000000",
  "101000110011100100101",
  "110011000000001101000",
  "101110111010001010101",
  "101100001100110011000",
  "010111110010001111110",
  "000000001001010001100",
  "111111101101111011101",
  "100000100011010101001",
  "101110100111111001110",
  "101110100010010011100",
  "101110101000001111111",
  "100000100000100111000",
  "111111101000011001101",
];

const REF_V4_M_PAIR = [
  "111111100011011011111101001111111",
  "100000100000011101001000101000001",
  "101110101010110011100111101011101",
  "101110101011101010011001001011101",
  "101110101100000101100111101011101",
  "100000101110001110001110101000001",
  "111111101010101010101010101111111",
  "000000001010100100100111100000000",
  "101111100001111101000010101111100",
  "101001011000101000111111001101101",
  "100000101011100110101110000010110",
  "010010010011101000000100010011101",
  "100001101010100100100001010111011",
  "011000011001011110001111101001111",
  "111010101101110001110000011101110",
  "010100010001000010111110111101100",
  "000110110110100011010010110111001",
  "101101000101101001111111101101101",
  "111001110110011101000110001110110",
  "000110010001010001101110110111101",
  "010111100000001110001001010011011",
  "101010001110001100100111111001101",
  "101001101000100110101110011010110",
  "100010010111100100000110010010100",
  "100100110100100101101011111110000",
  "000000001100110010011110100010101",
  "111111100011111110100011101010100",
  "100000101001011100011101100011111",
  "101110101101100000110100111111000",
  "101110101000010111001101010011011",
  "101110101100110000110000111101000",
  "100000100101100010111111000010100",
  "111111101011111011110000101101010",
];

const REF_V3_L_PAIR = [
  "11111110001011100011101111111",
  "10000010101001111110001000001",
  "10111010000010101010101011101",
  "10111010111011100101001011101",
  "10111010010000100011101011101",
  "10000010110110010010101000001",
  "11111110101010101010101111111",
  "00000000011100011000000000000",
  "11111011110111111111010101010",
  "00110101001010001101111110001",
  "10100111101010011010111110000",
  "10001001000100111010011101010",
  "10011111111001110110000001100",
  "10100101000111001101111010001",
  "00001010111000010010000111100",
  "11111100001000101000100000010",
  "01000011100001100100100001100",
  "10001101100110101011101110101",
  "10011111000011010110010100100",
  "10100100101000001011101010010",
  "10101011000001000111111110111",
  "00000000110111100000100011111",
  "11111110111000111111101011100",
  "10000010011110100000100010010",
  "10111010100001011110111110110",
  "10111010100110101111100101101",
  "10111010110010010100001111110",
  "10000010110110111011100111010",
  "11111110111001011101000100100",
];

const REF_V8_M = [
  "1111111001010000000010001000011000001000101111111",
  "1000001000001101011000000101011010000011101000001",
  "1011101010000010001011111010000101111001101011101",
  "1011101010111011111101001000001101011101001011101",
  "1011101011001001000001111111011000001000001011101",
  "1000001010101101111100100011111010000110001000001",
  "1111111010101010101010101010101010101010101111111",
  "0000000010001111100001100010000101111011100000000",
  "1011111001101110000100111110001101011000001111100",
  "0000110110101011110101111101011000001100011001111",
  "0000111111101011110001001101111010000101011011011",
  "1101100100110001001010011010000101111011100100001",
  "0001001001000010101000011000001101011000001100000",
  "1111010000010111110110101101011000001100011001111",
  "0101111100010101010011100101111010000101011011011",
  "1111110011101110100110111011000101111011100100001",
  "0110101111000101110101011000101101011000001100000",
  "0011100101111010011101101101111000001100011001111",
  "0001111100101011110001000100111010000101011011011",
  "1101100001010001011010011110000101111011100100001",
  "0100011001111011100100011010001101011000001100000",
  "0101110110001010001101101111011000001100011001111",
  "1111111110010110110001111111111010000101111111011",
  "0000100011100010011011100010000101111011100010001",
  "0100101011010100110101101010001101011001101010000",
  "0011100010010101100100100011011000001100100011111",
  "1100111111000000011001111111111010000100111111011",
  "1010110101110101110010100000000101111011111010001",
  "1110111111011110011101001010001101011001000100000",
  "0110100011101010000001010001011000001101001101111",
  "1100011101010110010101100101111010000100111001011",
  "1010010011011001011001110101000101111011111010001",
  "1001011010111000011101011011001101011001000100010",
  "1111010010000111110101111001011000001101001101111",
  "0100111001001010011001001101111010000100111001011",
  "1010110011010110100010100100000101111011111010001",
  "0011011110100010111101011010001101011001000100000",
  "1010000011011110000101011001011000001101001101111",
  "0100011101100011101001101101111010000100111001011",
  "0111000101000011011010100100000101111011111010001",
  "1110001101100110011101111110001101011001111110000",
  "0000000010001000000101100011011000001101100011111",
  "1111111000100010101001101011111010000101101011011",
  "1000001010011000110011100010000101111011100010001",
  "1011101010000110101000111110001101011000111110000",
  "1011101010010000011110011001011000001100000101101",
  "1011101010101001010011111101111010000100001101000",
  "1000001001110110001111001000000101111011011000001",
  "1111111010100101101100000100001101011001111010011",
];

describe("formato ISO y alineación del QR", () => {
  it("coloca los 15 bits de formato según la figura 25 en las versiones 1 a 10", () => {
    const lengths = [10, 20, 40, 50, 70, 90, 110, 140, 170, 200];
    for (let version = 1; version <= 10; version++) {
      const matrix = encodeQr("Z".repeat(lengths[version - 1]), "M");
      assert.equal(matrix.version, version);
      const split = readFormatCopy(matrix.modules, "split");
      const near = readFormatCopy(matrix.modules, "near");
      assert.deepEqual(split, near);
      const masked = formatValue(split);
      assert.equal(bchFormatOk(masked), true);
      const data = (masked ^ 0x5412) >>> 10;
      assert.equal(data >>> 3, 0b00);
      assert.equal(matrix.modules[matrix.size - 8][8], true);
    }
  });

  it("dibuja los patrones de alineación, también sobre la fila y columna 6", () => {
    const lengths = [10, 20, 40, 50, 70, 90, 110, 140, 170, 200];
    for (let version = 2; version <= 10; version++) {
      const matrix = encodeQr("Z".repeat(lengths[version - 1]), "M");
      assert.equal(matrix.version, version);
      assertAlignment(matrix.modules, version);
    }
    const v7 = encodeQr("Z".repeat(110), "M");
    assert.equal(v7.version, 7);
    assertAlignment(v7.modules, 7);
    assert.equal(v7.modules[6][22], true);
    assert.equal(v7.modules[22][6], true);
  });

  it("decodifica formato y datos ISO en v1-6 y v7-10, incluidas las URL pair", () => {
    const pair = "https://msi-jesus.tailba89b3.ts.net/?pair=123456";
    for (const ecc of ["M", "L"] as const) {
      const matrix = encodeQr(pair, ecc);
      assert.ok(matrix.version >= 1 && matrix.version <= 6);
      assert.equal(decodeBytePayload(matrix.modules, matrix.version), pair);
    }
    const long = `https://msi-jesus.tailba89b3.ts.net/?pair=${"A".repeat(90)}`;
    const wide = encodeQr(long, "M");
    assert.ok(wide.version >= 7 && wide.version <= 10);
    assert.equal(decodeBytePayload(wide.modules, wide.version), long);
    const v1 = encodeQr("HELLO-BYTE", "M");
    assert.equal(v1.version, 1);
    assert.equal(decodeBytePayload(v1.modules, 1), "HELLO-BYTE");
  });

  it("coincide bit a bit con matrices de referencia v1, v3, v4 y v8", () => {
    assert.deepEqual(rowsOf(encodeQr("HELLO-BYTE", "M").modules), REF_V1_M);
    assert.deepEqual(rowsOf(encodeQr("https://msi-jesus.tailba89b3.ts.net/?pair=123456", "M").modules), REF_V4_M_PAIR);
    assert.deepEqual(rowsOf(encodeQr("https://msi-jesus.tailba89b3.ts.net/?pair=123456", "L").modules), REF_V3_L_PAIR);
    assert.deepEqual(rowsOf(encodeQr("X".repeat(140), "M").modules), REF_V8_M);
  });
});
