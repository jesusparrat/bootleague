/** Generador QR local (ISO/IEC 18004, modo byte, versiones 1 a 10). */

export type QrEcc = "L" | "M";

export type QrMatrix = {
  version: number;
  size: number;
  ecc: QrEcc;
  modules: boolean[][];
};

const QUIET_ZONE = 4;
const MIN_VERSION = 1;
const MAX_VERSION = 10;

/** Codewords de corrección por bloque. Índice = versión. */
const ECC_PER_BLOCK: Record<QrEcc, readonly number[]> = {
  L: [-1, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18],
  M: [-1, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26],
};

/** Número de bloques de corrección. Índice = versión. */
const ECC_BLOCKS: Record<QrEcc, readonly number[]> = {
  L: [-1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4],
  M: [-1, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5],
};

const ECC_FORMAT_BITS: Record<QrEcc, number> = { L: 0b01, M: 0b00 };

const ALIGNMENT: readonly (readonly number[])[] = [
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

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function utf8Bytes(text: string): number[] {
  return Array.from(new TextEncoder().encode(text));
}

function rawDataModules(version: number): number {
  let result = (16 * version + 128) * version + 64;
  if (version >= 2) {
    const numAlign = Math.floor(version / 7) + 2;
    result -= (25 * numAlign - 10) * numAlign - 55;
    if (version >= 7) result -= 36;
  }
  return result;
}

function rawCodewords(version: number): number {
  return Math.floor(rawDataModules(version) / 8);
}

function dataCodewords(version: number, ecc: QrEcc): number {
  return rawCodewords(version) - ECC_PER_BLOCK[ecc][version] * ECC_BLOCKS[ecc][version];
}

function byteCapacity(version: number, ecc: QrEcc): number {
  const countBits = version <= 9 ? 8 : 16;
  const bits = dataCodewords(version, ecc) * 8 - 4 - countBits;
  return Math.floor(bits / 8);
}

function chooseVersion(byteLen: number, preferred: QrEcc): { version: number; ecc: QrEcc } {
  const order: QrEcc[] = preferred === "M" ? ["M", "L"] : ["L", "M"];
  for (const ecc of order) {
    for (let version = MIN_VERSION; version <= MAX_VERSION; version++) {
      if (byteLen <= byteCapacity(version, ecc)) return { version, ecc };
    }
  }
  throw new Error("El texto no cabe en un QR de versión 10.");
}

function appendBits(bits: number[], value: number, length: number): void {
  for (let i = length - 1; i >= 0; i--) bits.push((value >>> i) & 1);
}

function encodeDataBits(bytes: number[], version: number, ecc: QrEcc): number[] {
  const bits: number[] = [];
  appendBits(bits, 0b0100, 4);
  appendBits(bits, bytes.length, version <= 9 ? 8 : 16);
  for (const b of bytes) appendBits(bits, b, 8);

  const capacityBits = dataCodewords(version, ecc) * 8;
  const terminator = Math.min(4, capacityBits - bits.length);
  appendBits(bits, 0, terminator);
  while (bits.length % 8 !== 0) bits.push(0);

  const pad = [0xec, 0x11];
  let padIndex = 0;
  while (bits.length < capacityBits) {
    appendBits(bits, pad[padIndex % 2], 8);
    padIndex += 1;
  }
  return bits;
}

function bitsToBytes(bits: number[]): number[] {
  const out: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    let value = 0;
    for (let j = 0; j < 8; j++) value = (value << 1) | (bits[i + j] ?? 0);
    out.push(value);
  }
  return out;
}

function rsGenerator(degree: number): number[] {
  let poly = [1];
  for (let i = 0; i < degree; i++) {
    const next = new Array<number>(poly.length + 1).fill(0);
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], GF_EXP[i]);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data: number[], degree: number): number[] {
  const gen = rsGenerator(degree);
  const ecc = new Array<number>(degree).fill(0);
  for (const byte of data) {
    const factor = byte ^ ecc[0];
    ecc.shift();
    ecc.push(0);
    if (factor === 0) continue;
    for (let i = 0; i < degree; i++) ecc[i] ^= gfMul(gen[i + 1], factor);
  }
  return ecc;
}

function addEccAndInterleave(data: number[], version: number, ecc: QrEcc): number[] {
  const numBlocks = ECC_BLOCKS[ecc][version];
  const eccLen = ECC_PER_BLOCK[ecc][version];
  const raw = rawCodewords(version);
  const numShort = numBlocks - (raw % numBlocks);
  const shortTotal = Math.floor(raw / numBlocks);
  const shortData = shortTotal - eccLen;

  const blocks: { data: number[]; ecc: number[] }[] = [];
  let offset = 0;
  for (let i = 0; i < numBlocks; i++) {
    const len = shortData + (i < numShort ? 0 : 1);
    const slice = data.slice(offset, offset + len);
    offset += len;
    blocks.push({ data: slice, ecc: rsRemainder(slice, eccLen) });
  }

  const out: number[] = [];
  const maxData = shortData + 1;
  for (let i = 0; i < maxData; i++) {
    for (const block of blocks) {
      if (i < block.data.length) out.push(block.data[i]);
    }
  }
  for (let i = 0; i < eccLen; i++) {
    for (const block of blocks) out.push(block.ecc[i]);
  }
  return out;
}

function emptyGrid(size: number): boolean[][] {
  return Array.from({ length: size }, () => Array<boolean>(size).fill(false));
}

function setFinder(modules: boolean[][], reserved: boolean[][], row: number, col: number): void {
  for (let r = -1; r <= 7; r++) {
    for (let c = -1; c <= 7; c++) {
      const rr = row + r;
      const cc = col + c;
      if (rr < 0 || cc < 0 || rr >= modules.length || cc >= modules.length) continue;
      reserved[rr][cc] = true;
      const inFinder = r >= 0 && r <= 6 && c >= 0 && c <= 6;
      if (!inFinder) {
        modules[rr][cc] = false;
        continue;
      }
      const dark = r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4);
      modules[rr][cc] = dark;
    }
  }
}

function setAlignment(modules: boolean[][], reserved: boolean[][], row: number, col: number): void {
  for (let r = -2; r <= 2; r++) {
    for (let c = -2; c <= 2; c++) {
      const rr = row + r;
      const cc = col + c;
      reserved[rr][cc] = true;
      const dark = Math.max(Math.abs(r), Math.abs(c)) !== 1;
      modules[rr][cc] = dark;
    }
  }
}

function drawFunctionPatterns(modules: boolean[][], reserved: boolean[][], version: number): void {
  const size = modules.length;
  setFinder(modules, reserved, 0, 0);
  setFinder(modules, reserved, 0, size - 7);
  setFinder(modules, reserved, size - 7, 0);

  for (let i = 0; i < size; i++) {
    if (!reserved[6][i]) {
      reserved[6][i] = true;
      modules[6][i] = i % 2 === 0;
    }
    if (!reserved[i][6]) {
      reserved[i][6] = true;
      modules[i][6] = i % 2 === 0;
    }
  }

  const positions = ALIGNMENT[version];
  const last = positions.length - 1;
  for (let i = 0; i < positions.length; i++) {
    for (let j = 0; j < positions.length; j++) {
      // Solo se omiten los centros que pisan los tres finder. Los de la fila o columna 6 sí van.
      if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) continue;
      setAlignment(modules, reserved, positions[i], positions[j]);
    }
  }

  reserved[size - 8][8] = true;
  modules[size - 8][8] = true;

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

function placeData(modules: boolean[][], reserved: boolean[][], codewords: number[]): void {
  const size = modules.length;
  const bits: number[] = [];
  for (const byte of codewords) appendBits(bits, byte, 8);
  const remainder = rawDataModules(Math.floor((size - 17) / 4)) - codewords.length * 8;
  for (let i = 0; i < remainder; i++) bits.push(0);

  let bitIndex = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert++) {
      for (let j = 0; j < 2; j++) {
        const col = right - j;
        const upward = ((right + 1) & 2) === 0;
        const row = upward ? size - 1 - vert : vert;
        if (reserved[row][col]) continue;
        modules[row][col] = bitIndex < bits.length ? bits[bitIndex] === 1 : false;
        bitIndex += 1;
      }
    }
  }
}

function applyMask(modules: boolean[][], reserved: boolean[][], mask: number): void {
  const size = modules.length;
  for (let row = 0; row < size; row++) {
    for (let col = 0; col < size; col++) {
      if (reserved[row][col]) continue;
      if (maskBit(mask, row, col)) modules[row][col] = !modules[row][col];
    }
  }
}

function formatBits(ecc: QrEcc, mask: number): number {
  const data = (ECC_FORMAT_BITS[ecc] << 3) | mask;
  let rem = data << 10;
  for (let i = 14; i >= 10; i--) {
    if (((rem >>> i) & 1) !== 0) rem ^= 0x537 << (i - 10);
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function drawFormat(modules: boolean[][], ecc: QrEcc, mask: number): void {
  const size = modules.length;
  const bits = formatBits(ecc, mask);
  const bit = (i: number) => ((bits >>> i) & 1) === 1;

  // ISO/IEC 18004 figura 25: bit 0 junto al finder inferior izquierdo y al borde derecho.
  for (let i = 0; i < 15; i++) {
    const dark = bit(i);
    if (i < 6) modules[i][8] = dark;
    else if (i < 8) modules[i + 1][8] = dark;
    else modules[size - 15 + i][8] = dark;
  }
  for (let i = 0; i < 15; i++) {
    const dark = bit(i);
    if (i < 8) modules[8][size - 1 - i] = dark;
    else if (i < 9) modules[8][7] = dark;
    else modules[8][14 - i] = dark;
  }
  modules[size - 8][8] = true;
}

function versionBits(version: number): number {
  let rem = version << 12;
  for (let i = 17; i >= 12; i--) {
    if (((rem >>> i) & 1) !== 0) rem ^= 0x1f25 << (i - 12);
  }
  return (version << 12) | rem;
}

function drawVersion(modules: boolean[][], version: number): void {
  if (version < 7) return;
  const size = modules.length;
  const bits = versionBits(version);
  for (let i = 0; i < 18; i++) {
    const dark = ((bits >>> i) & 1) === 1;
    const a = size - 11 + (i % 3);
    const b = Math.floor(i / 3);
    modules[a][b] = dark;
    modules[b][a] = dark;
  }
}

function penaltyScore(modules: boolean[][]): number {
  const size = modules.length;
  let score = 0;

  const runPenalty = (line: boolean[]) => {
    let run = 1;
    for (let i = 1; i < line.length; i++) {
      if (line[i] === line[i - 1]) {
        run += 1;
      } else {
        if (run >= 5) score += 3 + (run - 5);
        run = 1;
      }
    }
    if (run >= 5) score += 3 + (run - 5);
  };

  for (let i = 0; i < size; i++) {
    runPenalty(modules[i]);
    runPenalty(modules.map((row) => row[i]));
  }

  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const v = modules[r][c];
      if (v === modules[r][c + 1] && v === modules[r + 1][c] && v === modules[r + 1][c + 1]) score += 3;
    }
  }

  const finderLike = (line: boolean[]) => {
    const pattern = [true, false, true, true, true, false, true, false, false, false, false];
    const reverse = [false, false, false, false, true, false, true, true, true, false, true];
    for (let i = 0; i <= line.length - 11; i++) {
      let a = true;
      let b = true;
      for (let j = 0; j < 11; j++) {
        if (line[i + j] !== pattern[j]) a = false;
        if (line[i + j] !== reverse[j]) b = false;
      }
      if (a || b) score += 40;
    }
  };
  for (let i = 0; i < size; i++) {
    finderLike(modules[i]);
    finderLike(modules.map((row) => row[i]));
  }

  let dark = 0;
  for (const row of modules) for (const cell of row) if (cell) dark += 1;
  const percent = (dark * 100) / (size * size);
  score += Math.floor(Math.abs(percent - 50) / 5) * 10;
  return score;
}

function cloneModules(modules: boolean[][]): boolean[][] {
  return modules.map((row) => row.slice());
}

export function encodeQr(text: string, preferredEcc: QrEcc = "M"): QrMatrix {
  const bytes = utf8Bytes(text);
  const { version, ecc } = chooseVersion(bytes.length, preferredEcc);
  const size = 21 + 4 * (version - 1);
  const dataBits = encodeDataBits(bytes, version, ecc);
  const codewords = addEccAndInterleave(bitsToBytes(dataBits), version, ecc);

  const reserved = emptyGrid(size);
  const base = emptyGrid(size);
  drawFunctionPatterns(base, reserved, version);
  placeData(base, reserved, codewords);

  let bestScore = Number.POSITIVE_INFINITY;
  let best = base;
  for (let mask = 0; mask < 8; mask++) {
    const candidate = cloneModules(base);
    applyMask(candidate, reserved, mask);
    drawFormat(candidate, ecc, mask);
    drawVersion(candidate, version);
    const score = penaltyScore(candidate);
    if (score < bestScore) {
      bestScore = score;
      best = candidate;
    }
  }
  return { version, size, ecc, modules: best };
}

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function qrSvg(text: string, options?: { ecc?: QrEcc; label?: string; modulePx?: number }): string {
  const matrix = encodeQr(text, options?.ecc ?? "M");
  const dim = matrix.size + QUIET_ZONE * 2;
  const modulePx = options?.modulePx ?? 6;
  const px = dim * modulePx;
  const label = escapeXml(options?.label ?? "Código QR de vinculación");
  const parts: string[] = [];
  for (let row = 0; row < matrix.size; row++) {
    for (let col = 0; col < matrix.size; col++) {
      if (!matrix.modules[row][col]) continue;
      parts.push(`<rect x="${col + QUIET_ZONE}" y="${row + QUIET_ZONE}" width="1" height="1"/>`);
    }
  }
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${dim} ${dim}" width="${px}" height="${px}" role="img" aria-label="${label}" shape-rendering="crispEdges">`,
    `<rect width="${dim}" height="${dim}" fill="#ffffff"/>`,
    `<g fill="#101113">${parts.join("")}</g>`,
    `</svg>`,
  ].join("");
}

export const QR_QUIET_ZONE = QUIET_ZONE;
