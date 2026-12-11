/**
 * Minimal single-file ESM QR Code Model 2 encoder.
 *
 * Algorithm & tables derived from qrcode-generator (https://github.com/kazuhikoarase/qrcode-generator)
 * Local zero-dependency single-file ESM port (QR Code Model 2, Versions 1..14, UTF-8 Byte mode); local SHA256 recorded in delivery report.
 *
 * The MIT License (MIT)
 * Copyright (c) 2009 Kazuhiko Arase
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in
 * all copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
 * THE SOFTWARE.
 */

export const ERROR_CORRECT_LEVEL = Object.freeze({
  L: 1,
  M: 0,
  Q: 3,
  H: 2,
});

const PAD0 = 0xec;
const PAD1 = 0x11;

const EXP_TABLE = new Array(256);
const LOG_TABLE = new Array(256);
for (let i = 0; i < 8; i += 1) EXP_TABLE[i] = 1 << i;
for (let i = 8; i < 256; i += 1) {
  EXP_TABLE[i] = EXP_TABLE[i - 4] ^ EXP_TABLE[i - 5] ^ EXP_TABLE[i - 6] ^ EXP_TABLE[i - 8];
}
for (let i = 0; i < 255; i += 1) LOG_TABLE[EXP_TABLE[i]] = i;

function glog(n) {
  if (n < 1) throw new Error(`glog(${n})`);
  return LOG_TABLE[n];
}

function gexp(n) {
  let v = n;
  while (v < 0) v += 255;
  while (v >= 256) v -= 255;
  return EXP_TABLE[v];
}

class Polynomial {
  constructor(num, shift = 0) {
    let offset = 0;
    while (offset < num.length && num[offset] === 0) offset += 1;
    this.num = new Array(num.length - offset + shift);
    for (let i = 0; i < num.length - offset; i += 1) this.num[i] = num[i + offset];
    for (let i = num.length - offset; i < this.num.length; i += 1) this.num[i] = 0;
  }

  getAt(index) {
    return this.num[index];
  }

  getLength() {
    return this.num.length;
  }

  multiply(other) {
    const num = new Array(this.getLength() + other.getLength() - 1).fill(0);
    for (let i = 0; i < this.getLength(); i += 1) {
      for (let j = 0; j < other.getLength(); j += 1) {
        num[i + j] ^= gexp(glog(this.getAt(i)) + glog(other.getAt(j)));
      }
    }
    return new Polynomial(num, 0);
  }

  mod(other) {
    if (this.getLength() - other.getLength() < 0) return this;
    const ratio = glog(this.getAt(0)) - glog(other.getAt(0));
    const num = this.num.slice();
    for (let i = 0; i < other.getLength(); i += 1) {
      num[i] ^= gexp(glog(other.getAt(i)) + ratio);
    }
    return new Polynomial(num, 0).mod(other);
  }
}

function getErrorCorrectPolynomial(errorCorrectLength) {
  let a = new Polynomial([1], 0);
  for (let i = 0; i < errorCorrectLength; i += 1) {
    a = a.multiply(new Polynomial([1, gexp(i)], 0));
  }
  return a;
}

// RS block table for Versions 1..14 (L, M, Q, H)
const RS_BLOCK_TABLE = [
  [1, 26, 19], [1, 26, 16], [1, 26, 13], [1, 26, 9],
  [1, 44, 34], [1, 44, 28], [1, 44, 22], [1, 44, 16],
  [1, 70, 55], [1, 70, 44], [2, 35, 17], [2, 35, 13],
  [1, 100, 80], [2, 50, 32], [2, 50, 24], [4, 25, 9],
  [1, 134, 108], [2, 67, 43], [2, 33, 15, 2, 34, 16], [2, 33, 11, 2, 34, 12],
  [2, 86, 68], [4, 43, 27], [4, 43, 19], [4, 43, 15],
  [2, 98, 78], [4, 49, 31], [2, 32, 14, 4, 33, 15], [4, 39, 13, 1, 40, 14],
  [2, 121, 97], [2, 60, 38, 2, 61, 39], [4, 40, 18, 2, 41, 19], [4, 40, 14, 2, 41, 15],
  [2, 146, 116], [3, 58, 36, 2, 59, 37], [4, 36, 16, 4, 37, 17], [4, 36, 12, 4, 37, 13],
  [2, 86, 68, 2, 87, 69], [4, 69, 43, 1, 70, 44], [6, 43, 19, 2, 44, 20], [6, 43, 15, 2, 44, 16],
  [4, 101, 81], [1, 80, 50, 4, 81, 51], [4, 50, 22, 4, 51, 23], [3, 36, 12, 8, 37, 13],
  [2, 116, 92, 2, 117, 93], [6, 58, 36, 2, 59, 37], [4, 46, 20, 6, 47, 21], [7, 42, 14, 4, 43, 15],
  [4, 133, 107], [8, 59, 37, 1, 60, 38], [8, 44, 20, 4, 45, 21], [12, 33, 11, 4, 34, 12],
  [3, 145, 115, 1, 146, 116], [4, 64, 40, 5, 65, 41], [11, 36, 16, 5, 37, 17], [11, 36, 12, 5, 37, 13],
];

const PATTERN_POSITION_TABLE = [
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
  [6, 30, 54],
  [6, 32, 58],
  [6, 34, 62],
  [6, 26, 46, 66],
];

function getRSBlocks(typeNumber, ecLevel) {
  const offset = ecLevel === 1 ? 0 : ecLevel === 0 ? 1 : ecLevel === 3 ? 2 : 3;
  const rsBlock = RS_BLOCK_TABLE[(typeNumber - 1) * 4 + offset];
  if (!rsBlock) throw new Error(`unsupported typeNumber=${typeNumber} ecLevel=${ecLevel}`);
  const list = [];
  for (let i = 0; i < rsBlock.length / 3; i += 1) {
    const count = rsBlock[i * 3];
    const totalCount = rsBlock[i * 3 + 1];
    const dataCount = rsBlock[i * 3 + 2];
    for (let j = 0; j < count; j += 1) list.push({ totalCount, dataCount });
  }
  return list;
}

class BitBuffer {
  constructor() {
    this.buffer = [];
    this.length = 0;
  }

  getLengthInBits() {
    return this.length;
  }

  put(num, length) {
    for (let i = 0; i < length; i += 1) {
      this.putBit(((num >>> (length - i - 1)) & 1) === 1);
    }
  }

  putBit(bit) {
    const bufIndex = Math.floor(this.length / 8);
    if (this.buffer.length <= bufIndex) this.buffer.push(0);
    if (bit) this.buffer[bufIndex] |= 0x80 >>> (this.length % 8);
    this.length += 1;
  }
}

const G15 = (1 << 10) | (1 << 8) | (1 << 5) | (1 << 4) | (1 << 2) | (1 << 1) | 1;
const G15_MASK = (1 << 14) | (1 << 12) | (1 << 10) | (1 << 4) | (1 << 1);
const G18 = (1 << 12) | (1 << 11) | (1 << 10) | (1 << 9) | (1 << 8) | (1 << 5) | (1 << 2) | 1;

function getBCHDigit(data) {
  let digit = 0;
  let d = data;
  while (d !== 0) {
    digit += 1;
    d >>>= 1;
  }
  return digit;
}

function getBCHTypeInfo(data) {
  let d = data << 10;
  while (getBCHDigit(d) - getBCHDigit(G15) >= 0) {
    d ^= G15 << (getBCHDigit(d) - getBCHDigit(G15));
  }
  return ((data << 10) | d) ^ G15_MASK;
}

function getBCHTypeNumber(data) {
  let d = data << 12;
  while (getBCHDigit(d) - getBCHDigit(G18) >= 0) {
    d ^= G18 << (getBCHDigit(d) - getBCHDigit(G18));
  }
  return (data << 12) | d;
}

function getMask(maskPattern, i, j) {
  switch (maskPattern) {
    case 0: return (i + j) % 2 === 0;
    case 1: return i % 2 === 0;
    case 2: return j % 3 === 0;
    case 3: return (i + j) % 3 === 0;
    case 4: return (Math.floor(i / 2) + Math.floor(j / 3)) % 2 === 0;
    case 5: return ((i * j) % 2) + ((i * j) % 3) === 0;
    case 6: return (((i * j) % 2) + ((i * j) % 3)) % 2 === 0;
    case 7: return (((i * j) % 3) + ((i + j) % 2)) % 2 === 0;
    default: throw new Error(`bad maskPattern: ${maskPattern}`);
  }
}

function createData(typeNumber, ecLevel, bytes) {
  const rsBlocks = getRSBlocks(typeNumber, ecLevel);
  const buffer = new BitBuffer();
  buffer.put(4, 4); // 8-bit byte mode
  buffer.put(bytes.length, typeNumber < 10 ? 8 : 16);
  for (let i = 0; i < bytes.length; i += 1) buffer.put(bytes[i], 8);

  let totalDataCount = 0;
  for (let i = 0; i < rsBlocks.length; i += 1) totalDataCount += rsBlocks[i].dataCount;
  if (buffer.getLengthInBits() > totalDataCount * 8) {
    throw new Error(`code length overflow (${buffer.getLengthInBits()} > ${totalDataCount * 8})`);
  }
  if (buffer.getLengthInBits() + 4 <= totalDataCount * 8) buffer.put(0, 4);
  while (buffer.getLengthInBits() % 8 !== 0) buffer.putBit(false);
  for (;;) {
    if (buffer.getLengthInBits() >= totalDataCount * 8) break;
    buffer.put(PAD0, 8);
    if (buffer.getLengthInBits() >= totalDataCount * 8) break;
    buffer.put(PAD1, 8);
  }

  let offset = 0;
  let maxDcCount = 0;
  let maxEcCount = 0;
  const dcdata = new Array(rsBlocks.length);
  const ecdata = new Array(rsBlocks.length);

  for (let r = 0; r < rsBlocks.length; r += 1) {
    const dcCount = rsBlocks[r].dataCount;
    const ecCount = rsBlocks[r].totalCount - dcCount;
    maxDcCount = Math.max(maxDcCount, dcCount);
    maxEcCount = Math.max(maxEcCount, ecCount);
    dcdata[r] = new Array(dcCount);
    for (let i = 0; i < dcCount; i += 1) dcdata[r][i] = 0xff & buffer.buffer[i + offset];
    offset += dcCount;

    const rsPoly = getErrorCorrectPolynomial(ecCount);
    const rawPoly = new Polynomial(dcdata[r], rsPoly.getLength() - 1);
    const modPoly = rawPoly.mod(rsPoly);
    ecdata[r] = new Array(rsPoly.getLength() - 1);
    for (let i = 0; i < ecdata[r].length; i += 1) {
      const modIndex = i + modPoly.getLength() - ecdata[r].length;
      ecdata[r][i] = modIndex >= 0 ? modPoly.getAt(modIndex) : 0;
    }
  }

  let totalCodeCount = 0;
  for (let i = 0; i < rsBlocks.length; i += 1) totalCodeCount += rsBlocks[i].totalCount;
  const data = new Array(totalCodeCount);
  let idx = 0;
  for (let i = 0; i < maxDcCount; i += 1) {
    for (let r = 0; r < rsBlocks.length; r += 1) {
      if (i < dcdata[r].length) data[idx++] = dcdata[r][i];
    }
  }
  for (let i = 0; i < maxEcCount; i += 1) {
    for (let r = 0; r < rsBlocks.length; r += 1) {
      if (i < ecdata[r].length) data[idx++] = ecdata[r][i];
    }
  }
  return data;
}

function buildMatrix(typeNumber, ecLevel, data, maskPattern, testMode) {
  const moduleCount = typeNumber * 4 + 17;
  const modules = Array.from({ length: moduleCount }, () => new Array(moduleCount).fill(null));

  const setupPositionProbePattern = (row, col) => {
    for (let r = -1; r <= 7; r += 1) {
      if (row + r <= -1 || moduleCount <= row + r) continue;
      for (let c = -1; c <= 7; c += 1) {
        if (col + c <= -1 || moduleCount <= col + c) continue;
        modules[row + r][col + c] =
          (0 <= r && r <= 6 && (c === 0 || c === 6)) ||
          (0 <= c && c <= 6 && (r === 0 || r === 6)) ||
          (2 <= r && r <= 4 && 2 <= c && c <= 4);
      }
    }
  };

  setupPositionProbePattern(0, 0);
  setupPositionProbePattern(moduleCount - 7, 0);
  setupPositionProbePattern(0, moduleCount - 7);

  const pos = PATTERN_POSITION_TABLE[typeNumber - 1];
  for (let i = 0; i < pos.length; i += 1) {
    for (let j = 0; j < pos.length; j += 1) {
      const row = pos[i];
      const col = pos[j];
      if (modules[row][col] !== null) continue;
      for (let r = -2; r <= 2; r += 1) {
        for (let c = -2; c <= 2; c += 1) {
          modules[row + r][col + c] = r === -2 || r === 2 || c === -2 || c === 2 || (r === 0 && c === 0);
        }
      }
    }
  }

  for (let r = 8; r < moduleCount - 8; r += 1) {
    if (modules[r][6] === null) modules[r][6] = r % 2 === 0;
  }
  for (let c = 8; c < moduleCount - 8; c += 1) {
    if (modules[6][c] === null) modules[6][c] = c % 2 === 0;
  }

  const formatBits = getBCHTypeInfo((ecLevel << 3) | maskPattern);
  for (let i = 0; i < 15; i += 1) {
    const mod = !testMode && ((formatBits >> i) & 1) === 1;
    if (i < 6) modules[i][8] = mod;
    else if (i < 8) modules[i + 1][8] = mod;
    else modules[moduleCount - 15 + i][8] = mod;

    if (i < 8) modules[8][moduleCount - i - 1] = mod;
    else if (i < 9) modules[8][15 - i - 1 + 1] = mod;
    else modules[8][15 - i - 1] = mod;
  }
  modules[moduleCount - 8][8] = !testMode;

  if (typeNumber >= 7) {
    const bits = getBCHTypeNumber(typeNumber);
    for (let i = 0; i < 18; i += 1) {
      const mod = !testMode && ((bits >> i) & 1) === 1;
      modules[Math.floor(i / 3)][(i % 3) + moduleCount - 8 - 3] = mod;
      modules[(i % 3) + moduleCount - 8 - 3][Math.floor(i / 3)] = mod;
    }
  }

  let inc = -1;
  let row = moduleCount - 1;
  let bitIndex = 7;
  let byteIndex = 0;
  for (let col = moduleCount - 1; col > 0; col -= 2) {
    if (col === 6) col -= 1;
    for (;;) {
      for (let c = 0; c < 2; c += 1) {
        if (modules[row][col - c] === null) {
          let dark = false;
          if (byteIndex < data.length) dark = ((data[byteIndex] >>> bitIndex) & 1) === 1;
          if (getMask(maskPattern, row, col - c)) dark = !dark;
          modules[row][col - c] = dark;
          bitIndex -= 1;
          if (bitIndex === -1) {
            byteIndex += 1;
            bitIndex = 7;
          }
        }
      }
      row += inc;
      if (row < 0 || moduleCount <= row) {
        row -= inc;
        inc = -inc;
        break;
      }
    }
  }
  return modules;
}

function getLostPoint(modules) {
  const n = modules.length;
  let lostPoint = 0;

  for (let row = 0; row < n; row += 1) {
    for (let col = 0; col < n; col += 1) {
      let sameCount = 0;
      const dark = modules[row][col];
      for (let r = -1; r <= 1; r += 1) {
        if (row + r < 0 || n <= row + r) continue;
        for (let c = -1; c <= 1; c += 1) {
          if (col + c < 0 || n <= col + c || (r === 0 && c === 0)) continue;
          if (dark === modules[row + r][col + c]) sameCount += 1;
        }
      }
      if (sameCount > 5) lostPoint += 3 + sameCount - 5;
    }
  }

  for (let row = 0; row < n - 1; row += 1) {
    for (let col = 0; col < n - 1; col += 1) {
      let count = 0;
      if (modules[row][col]) count += 1;
      if (modules[row + 1][col]) count += 1;
      if (modules[row][col + 1]) count += 1;
      if (modules[row + 1][col + 1]) count += 1;
      if (count === 0 || count === 4) lostPoint += 3;
    }
  }

  for (let row = 0; row < n; row += 1) {
    for (let col = 0; col < n - 6; col += 1) {
      if (
        modules[row][col] && !modules[row][col + 1] && modules[row][col + 2] &&
        modules[row][col + 3] && modules[row][col + 4] && !modules[row][col + 5] && modules[row][col + 6]
      ) lostPoint += 40;
      if (
        modules[col][row] && !modules[col + 1][row] && modules[col + 2][row] &&
        modules[col + 3][row] && modules[col + 4][row] && !modules[col + 5][row] && modules[col + 6][row]
      ) lostPoint += 40;
    }
  }

  let darkCount = 0;
  for (let row = 0; row < n; row += 1) {
    for (let col = 0; col < n; col += 1) {
      if (modules[row][col]) darkCount += 1;
    }
  }
  const ratio = Math.abs((100 * darkCount) / n / n - 50) / 5;
  lostPoint += ratio * 10;
  return lostPoint;
}

function encodeUtf8Bytes(text) {
  return Array.from(new TextEncoder().encode(String(text)));
}

export function createQrMatrix(text, ecName = 'M') {
  const ecLevel = Object.prototype.hasOwnProperty.call(ERROR_CORRECT_LEVEL, ecName)
    ? ERROR_CORRECT_LEVEL[ecName]
    : ERROR_CORRECT_LEVEL.M;
  const bytes = encodeUtf8Bytes(text);

  let typeNumber = 0;
  for (let v = 1; v <= 14; v += 1) {
    const blocks = getRSBlocks(v, ecLevel);
    const totalData = blocks.reduce((sum, b) => sum + b.dataCount, 0);
    const headerBits = 4 + (v < 10 ? 8 : 16);
    if (headerBits + bytes.length * 8 <= totalData * 8) {
      typeNumber = v;
      break;
    }
  }
  if (!typeNumber) {
    throw new Error(`QR payload too large (${bytes.length} bytes)`);
  }

  const data = createData(typeNumber, ecLevel, bytes);
  let bestPattern = 0;
  let minLostPoint = Infinity;
  for (let pattern = 0; pattern < 8; pattern += 1) {
    const testModules = buildMatrix(typeNumber, ecLevel, data, pattern, true);
    const lost = getLostPoint(testModules);
    if (lost < minLostPoint) {
      minLostPoint = lost;
      bestPattern = pattern;
    }
  }
  return buildMatrix(typeNumber, ecLevel, data, bestPattern, false);
}

export function qrToSvg(text, { ecLevel = 'M', margin = 2, cellSize = 4, fg = '#111827', bg = '#ffffff' } = {}) {
  const modules = createQrMatrix(text, ecLevel);
  const n = modules.length;
  const size = (n + margin * 2) * cellSize;
  const rects = [];
  for (let r = 0; r < n; r += 1) {
    for (let c = 0; c < n; c += 1) {
      if (modules[r][c]) {
        const x = (c + margin) * cellSize;
        const y = (r + margin) * cellSize;
        rects.push(`M${x},${y}h${cellSize}v${cellSize}h-${cellSize}z`);
      }
    }
  }
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" shape-rendering="crispEdges">` +
    `<rect width="100%" height="100%" fill="${bg}"/>` +
    `<path d="${rects.join('')}" fill="${fg}"/>` +
    `</svg>`
  );
}

export function qrToTerminal(text, { ecLevel = 'M', margin = 1 } = {}) {
  const modules = createQrMatrix(text, ecLevel);
  const n = modules.length;
  const total = n + margin * 2;
  const isDark = (r, c) => {
    const mr = r - margin;
    const mc = c - margin;
    if (mr < 0 || mc < 0 || mr >= n || mc >= n) return false;
    return Boolean(modules[mr][mc]);
  };
  const lines = [];
  for (let r = 0; r < total; r += 2) {
    let line = '';
    for (let c = 0; c < total; c += 1) {
      const top = isDark(r, c);
      const bot = r + 1 < total ? isDark(r + 1, c) : false;
      if (top && bot) line += '█';
      else if (top && !bot) line += '▀';
      else if (!top && bot) line += '▄';
      else line += ' ';
    }
    lines.push(line);
  }
  return lines.join('\n');
}
