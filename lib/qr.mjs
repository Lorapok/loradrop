/**
 * Zero-dependency QR Code SVG generator (Byte mode, ECC Level M, Versions 1-6).
 * Handles URLs up to 106 UTF-8 bytes cleanly for offline LAN pairing.
 */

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
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
})();

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree) {
  let poly = [1];
  for (let i = 0; i < degree; i++) {
    const next = new Array(poly.length + 1).fill(0);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsEncode(data, eccLen) {
  const gen = rsGeneratorPoly(eccLen);
  const res = new Uint8Array(data.length + eccLen);
  res.set(data, 0);
  for (let i = 0; i < data.length; i++) {
    const coef = res[i];
    if (coef !== 0) {
      for (let j = 1; j < gen.length; j++) {
        res[i + j] ^= gfMul(gen[j], coef);
      }
    }
  }
  return res.slice(data.length);
}

// Versions 1..6, ECC Level M
const VERSION_SPECS = [
  null,
  { size: 21, totalData: 16, blocks: 1, dataPerBlock: 16, eccPerBlock: 10, align: [], rem: 0 },
  { size: 25, totalData: 28, blocks: 1, dataPerBlock: 28, eccPerBlock: 16, align: [6, 18], rem: 7 },
  { size: 29, totalData: 44, blocks: 1, dataPerBlock: 44, eccPerBlock: 26, align: [6, 22], rem: 7 },
  { size: 33, totalData: 64, blocks: 2, dataPerBlock: 32, eccPerBlock: 18, align: [6, 26], rem: 7 },
  { size: 37, totalData: 86, blocks: 2, dataPerBlock: 43, eccPerBlock: 24, align: [6, 30], rem: 7 },
  { size: 41, totalData: 108, blocks: 4, dataPerBlock: 27, eccPerBlock: 16, align: [6, 34], rem: 7 },
];

// Precomputed BCH(15,5) format strings for ECC Level M (00) and masks 0..7
const FORMAT_M = [
  0x5412, 0x5125, 0x5e7c, 0x5b4b,
  0x45f9, 0x40ce, 0x4f97, 0x4aa0,
];

function encodeBytes(text) {
  const bytes = Buffer.from(text, 'utf8');
  let specIdx = -1;
  for (let v = 1; v < VERSION_SPECS.length; v++) {
    // 4-bit mode + 8-bit count + bytes + 4-bit terminator
    if (bytes.length + 2 <= VERSION_SPECS[v].totalData) {
      specIdx = v;
      break;
    }
  }
  if (specIdx === -1) {
    throw new Error(`QR payload too long (${bytes.length} bytes)`);
  }

  const spec = VERSION_SPECS[specIdx];
  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
  };

  pushBits(0b0100, 4); // Byte mode
  pushBits(bytes.length, 8);
  for (const b of bytes) pushBits(b, 8);

  const maxBits = spec.totalData * 8;
  const termLen = Math.min(4, maxBits - bits.length);
  pushBits(0, termLen);
  while (bits.length % 8 !== 0) bits.push(0);

  const dataBytes = [];
  for (let i = 0; i < bits.length; i += 8) {
    let val = 0;
    for (let j = 0; j < 8; j++) val = (val << 1) | bits[i + j];
    dataBytes.push(val);
  }
  let padToggle = 0;
  while (dataBytes.length < spec.totalData) {
    dataBytes.push(padToggle === 0 ? 0xec : 0x11);
    padToggle ^= 1;
  }

  const dataBlocks = [];
  const eccBlocks = [];
  for (let b = 0; b < spec.blocks; b++) {
    const start = b * spec.dataPerBlock;
    const block = Uint8Array.from(dataBytes.slice(start, start + spec.dataPerBlock));
    dataBlocks.push(block);
    eccBlocks.push(rsEncode(block, spec.eccPerBlock));
  }

  const finalBytes = [];
  for (let i = 0; i < spec.dataPerBlock; i++) {
    for (let b = 0; b < spec.blocks; b++) finalBytes.push(dataBlocks[b][i]);
  }
  for (let i = 0; i < spec.eccPerBlock; i++) {
    for (let b = 0; b < spec.blocks; b++) finalBytes.push(eccBlocks[b][i]);
  }

  const stream = [];
  for (const byte of finalBytes) {
    for (let i = 7; i >= 0; i--) stream.push((byte >> i) & 1);
  }
  for (let i = 0; i < spec.rem; i++) stream.push(0);

  return { spec, stream };
}

function buildMatrix(spec, stream) {
  const n = spec.size;
  const modules = Array.from({ length: n }, () => new Int8Array(n).fill(-1));
  const reserved = Array.from({ length: n }, () => new Uint8Array(n));

  const setFixed = (r, c, val) => {
    if (r >= 0 && r < n && c >= 0 && c < n) {
      modules[r][c] = val ? 1 : 0;
      reserved[r][c] = 1;
    }
  };

  const drawFinder = (top, left) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = top + dr;
        const c = left + dc;
        if (r < 0 || r >= n || c < 0 || c >= n) continue;
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const onBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        const inInner = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        setFixed(r, c, inOuter && (onBorder || inInner));
      }
    }
  };

  drawFinder(0, 0);
  drawFinder(0, n - 7);
  drawFinder(n - 7, 0);

  // Timing patterns
  for (let i = 8; i < n - 8; i++) {
    setFixed(6, i, i % 2 === 0);
    setFixed(i, 6, i % 2 === 0);
  }

  // Alignment patterns
  for (const rCenter of spec.align) {
    for (const cCenter of spec.align) {
      if (reserved[rCenter][cCenter]) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const onEdge = Math.abs(dr) === 2 || Math.abs(dc) === 2;
          const isCenter = dr === 0 && dc === 0;
          setFixed(rCenter + dr, cCenter + dc, onEdge || isCenter);
        }
      }
    }
  }

  // Dark module
  setFixed(n - 8, 8, 1);

  // Reserve format info zones
  for (let i = 0; i < 9; i++) {
    if (!reserved[8][i]) reserved[8][i] = 1;
    if (!reserved[i][8]) reserved[i][8] = 1;
  }
  for (let i = n - 8; i < n; i++) {
    if (!reserved[8][i]) reserved[8][i] = 1;
    if (!reserved[i][8]) reserved[i][8] = 1;
  }

  // Place data bits in zigzag
  let bitIdx = 0;
  let upward = true;
  for (let col = n - 1; col >= 1; col -= 2) {
    if (col === 6) col--;
    for (let step = 0; step < n; step++) {
      const row = upward ? n - 1 - step : step;
      for (let dx = 0; dx < 2; dx++) {
        const c = col - dx;
        if (!reserved[row][c]) {
          modules[row][c] = bitIdx < stream.length ? stream[bitIdx++] : 0;
        }
      }
    }
    upward = !upward;
  }

  const maskFn = [
    (r, c) => (r + c) % 2 === 0,
    (r) => r % 2 === 0,
    (_r, c) => c % 3 === 0,
    (r, c) => (r + c) % 3 === 0,
    (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
    (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
    (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
    (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
  ];

  let bestMask = 0;
  let bestPenalty = Infinity;
  let bestGrid = null;

  for (let m = 0; m < 8; m++) {
    const grid = modules.map((row, r) =>
      row.map((val, c) => (reserved[r][c] ? val : val ^ (maskFn[m](r, c) ? 1 : 0)))
    );
    applyFormat(grid, FORMAT_M[m], n);
    const penalty = scorePenalty(grid, n);
    if (penalty < bestPenalty) {
      bestPenalty = penalty;
      bestMask = m;
      bestGrid = grid;
    }
  }

  return { grid: bestGrid, size: n, mask: bestMask };
}

function applyFormat(grid, fmt, n) {
  for (let i = 0; i < 6; i++) {
    const bit = (fmt >> (14 - i)) & 1;
    grid[8][i] = bit;
    grid[n - 1 - i][8] = bit;
  }
  grid[8][7] = (fmt >> 8) & 1;
  grid[n - 7][8] = (fmt >> 8) & 1;
  grid[8][8] = (fmt >> 7) & 1;
  grid[8][n - 8] = (fmt >> 7) & 1;
  grid[7][8] = (fmt >> 6) & 1;
  grid[8][n - 7] = (fmt >> 6) & 1;
  for (let i = 0; i < 6; i++) {
    const bit = (fmt >> (5 - i)) & 1;
    grid[5 - i][8] = bit;
    grid[8][n - 6 + i] = bit;
  }
}

function scorePenalty(grid, n) {
  let penalty = 0;
  // Rule 1: 5+ consecutive same color in row or col
  for (let r = 0; r < n; r++) {
    let runR = 1;
    let runC = 1;
    for (let i = 1; i < n; i++) {
      if (grid[r][i] === grid[r][i - 1]) runR++;
      else {
        if (runR >= 5) penalty += 3 + (runR - 5);
        runR = 1;
      }
      if (grid[i][r] === grid[i - 1][r]) runC++;
      else {
        if (runC >= 5) penalty += 3 + (runC - 5);
        runC = 1;
      }
    }
    if (runR >= 5) penalty += 3 + (runR - 5);
    if (runC >= 5) penalty += 3 + (runC - 5);
  }
  // Rule 2: 2x2 blocks
  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      const v = grid[r][c];
      if (v === grid[r][c + 1] && v === grid[r + 1][c] && v === grid[r + 1][c + 1]) {
        penalty += 3;
      }
    }
  }
  return penalty;
}

export function generateQrMatrix(text) {
  const { spec, stream } = encodeBytes(text);
  return buildMatrix(spec, stream);
}

export function generateQrSvg(text, { dark = '#1f2d24', light = '#fffaf4', quiet = 3 } = {}) {
  const { grid, size } = generateQrMatrix(text);
  const total = size + quiet * 2;
  let d = '';
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (grid[r][c] === 1) {
        d += `M${c + quiet},${r + quiet}h1v1h-1z`;
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" shape-rendering="crispEdges" role="img" aria-label="QR code for ${escapeXml(text)}"><rect width="${total}" height="${total}" rx="2" fill="${light}"/><path d="${d}" fill="${dark}"/></svg>`;
}

function escapeXml(s) {
  return String(s).replace(/[<>&"']/g, (ch) => (
    { '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[ch]
  ));
}
