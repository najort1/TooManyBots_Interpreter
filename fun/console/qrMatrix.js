import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const QRCode = require('../../node_modules/qrcode-terminal/vendor/QRCode/index.js');
const QRErrorCorrectLevel = require('../../node_modules/qrcode-terminal/vendor/QRCode/QRErrorCorrectLevel.js');

/**
 * Codifica um payload de texto (ex.: string QR do Baileys) em uma matriz binária pura.
 * Nunca imprime nada no terminal e não usa dependências externas além do encoder puro JS.
 *
 * @param {string} text
 * @returns {{ size: number, modules: string }}
 */
export function encodeQrMatrix(text) {
  if (typeof text !== 'string' || text.length === 0) {
    throw new TypeError('QR payload must be a non-empty string');
  }

  // Baileys gera payloads longos (~160-280+ chars). Para payloads curtos tentamos M,
  // caindo para L quando maior ou em overflow para maximizar capacidade com typeNumber automático (0).
  const levelsToTry = text.length <= 140
    ? [QRErrorCorrectLevel.M, QRErrorCorrectLevel.L]
    : [QRErrorCorrectLevel.L, QRErrorCorrectLevel.M];

  let lastError = null;
  let qr = null;

  for (const level of levelsToTry) {
    try {
      const candidate = new QRCode(0, level);
      candidate.addData(text);
      candidate.make();
      qr = candidate;
      break;
    } catch (err) {
      lastError = err;
    }
  }

  if (!qr) {
    throw new Error(`Failed to encode QR matrix (${lastError?.message || 'overflow'})`);
  }

  const size = qr.getModuleCount();
  const bits = new Array(size * size);
  let idx = 0;

  for (let row = 0; row < size; row += 1) {
    for (let col = 0; col < size; col += 1) {
      bits[idx] = qr.isDark(row, col) ? '1' : '0';
      idx += 1;
    }
  }

  return {
    size,
    modules: bits.join(''),
  };
}

function hashSeed(seed) {
  const str = String(seed || 'DEMO-A');
  let h = 2166136261;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * Gera uma matriz geométrica puramente ilustrativa para o Modo Demonstração.
 * Propositalmente NÃO contém padrões de finder (7x7) de QR real, portanto não é escaneável.
 *
 * @param {string} [seed='DEMO-A']
 * @returns {{ size: number, modules: string }}
 */
export function createIllustrativeDemoQrMatrix(seed = 'DEMO-A') {
  const size = 25;
  const h0 = hashSeed(seed);
  const phase = (h0 % 5) + 1;
  const xorMask = (h0 >>> 3) & 0xff;
  const bits = new Array(size * size);

  let idx = 0;
  for (let r = 0; r < size; r += 1) {
    for (let c = 0; c < size; c += 1) {
      // Borda vazia de 1 módulo para visual limpo e zero chance de finder pattern válido
      if (r === 0 || c === 0 || r === size - 1 || c === size - 1) {
        bits[idx++] = '0';
        continue;
      }

      // Cantos decorativos em L simples (não são quadrados concêntricos 7x7 de QR)
      const inTopLeft = r <= 4 && c <= 4;
      const inTopRight = r <= 4 && c >= size - 5;
      const inBottomLeft = r >= size - 5 && c <= 4;

      if (inTopLeft || inTopRight || inBottomLeft) {
        const isCornerArm =
          (inTopLeft && (r === 1 || c === 1)) ||
          (inTopRight && (r === 1 || c === size - 2)) ||
          (inBottomLeft && (r === size - 2 || c === 1));
        bits[idx++] = isCornerArm ? '1' : '0';
        continue;
      }

      // Padrão geométrico determinístico variando por seed
      const dr = Math.abs(r - 12);
      const dc = Math.abs(c - 12);
      const ring = (dr + dc + phase) % 3 === 0;
      const hashBit = (((r * 31 + c * 17) ^ xorMask ^ (h0 >>> ((r + c) % 16))) & 3) === 0;
      bits[idx++] = (ring || hashBit) ? '1' : '0';
    }
  }

  return {
    size,
    modules: bits.join(''),
  };
}

export default {
  encodeQrMatrix,
  createIllustrativeDemoQrMatrix,
};
