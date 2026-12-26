/**
 * A QR code as an SVG path, for text up to 512 bytes (byte mode, error correction M). Written out here because Home has no
 * QR dependency and the code to scan is a private address that must not go through an outside service.
 * Follows ISO/IEC 18004: data and error-correction blocks, the fixed patterns, then the mask with the lowest penalty.
 */
// Error correction M per version: [codewords per block for correction, blocks in group 1, data codewords there, blocks in group 2].
const BLOCKS = [null, [10, 1, 16, 0], [16, 1, 28, 0], [26, 1, 44, 0], [18, 2, 32, 0], [24, 2, 43, 0], [16, 4, 27, 0], [18, 4, 31, 0], [22, 2, 38, 2], [22, 3, 36, 2], [26, 4, 43, 1],
  [30, 1, 50, 4], [22, 6, 36, 2], [22, 8, 37, 1], [24, 4, 40, 5], [24, 5, 41, 5], [28, 7, 45, 3], [28, 10, 46, 1], [26, 9, 43, 4], [26, 3, 44, 11], [26, 3, 41, 13]];
const ALIGN = [null, [], [18], [22], [26], [30], [34], [22, 38], [24, 42], [26, 46], [28, 50], [30, 54], [32, 58], [34, 62], [26, 46, 66], [26, 48, 70], [26, 50, 74], [30, 54, 78], [30, 56, 82], [30, 58, 86], [34, 62, 90]];

const EXP = new Uint8Array(512), LOG = new Uint8Array(256);
for (let i = 0, x = 1; i < 255; i++) { EXP[i] = EXP[i + 255] = x; LOG[x] = i; x = x << 1 ^ (x & 128 ? 0x11d : 0); }
const times = (a, b) => a && b ? EXP[LOG[a] + LOG[b]] : 0;

function correction(data, size) {
  let generator = [1];
  for (let i = 0; i < size; i++) {
    const next = new Array(generator.length + 1).fill(0);
    generator.forEach((value, at) => { next[at] ^= value; next[at + 1] ^= times(value, EXP[i]); });
    generator = next;
  }
  const rest = [...data, ...new Array(size).fill(0)];
  for (let i = 0; i < data.length; i++) { const factor = rest[i]; if (factor) generator.forEach((value, at) => { rest[i + at] ^= times(value, factor); }); }
  return rest.slice(data.length);
}

function codewords(bytes, version) {
  const [size, first, length, second] = BLOCKS[version], capacity = first * length + second * (length + 1);
  const bits = [], push = (value, count) => { for (let i = count - 1; i >= 0; i--) bits.push(value >> i & 1); };
  push(4, 4); push(bytes.length, version < 10 ? 8 : 16); for (const byte of bytes) push(byte, 8);
  for (let i = 0; i < 4 && bits.length < capacity * 8; i++) bits.push(0);
  while (bits.length % 8) bits.push(0);
  const data = []; for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(''), 2));
  for (let pad = 0; data.length < capacity; pad++) data.push(pad % 2 ? 0x11 : 0xec);
  const blocks = []; let at = 0;
  for (let i = 0; i < first + second; i++) { const count = length + (i < first ? 0 : 1); blocks.push(data.slice(at, at += count)); }
  const checks = blocks.map(block => correction(block, size)), out = [];
  for (let i = 0; i <= length; i++) for (const block of blocks) if (i < block.length) out.push(block[i]);
  for (let i = 0; i < size; i++) for (const check of checks) out.push(check[i]);
  return out;
}

const MASKS = [(r, c) => (r + c) % 2, r => r % 2, (r, c) => c % 3, (r, c) => (r + c) % 3, (r, c) => ((r >> 1) + Math.floor(c / 3)) % 2,
  (r, c) => r * c % 2 + r * c % 3, (r, c) => (r * c % 2 + r * c % 3) % 2, (r, c) => ((r + c) % 2 + r * c % 3) % 2];

function penalty(grid) {
  const n = grid.length, column = c => grid.map(row => row[c]); let score = 0, dark = 0;
  for (let i = 0; i < n; i++) for (const line of [grid[i], column(i)]) {
    for (let at = 0, run = 1; at < n; at++, run++) if (line[at] !== line[at + 1]) { if (run >= 5) score += run - 2; run = 0; }
    const text = line.join(''); for (const mark of ['10111010000', '00001011101']) for (let at = text.indexOf(mark); at >= 0; at = text.indexOf(mark, at + 1)) score += 40;
  }
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
    dark += grid[r][c];
    if (r && c && grid[r][c] === grid[r - 1][c] && grid[r][c] === grid[r][c - 1] && grid[r][c] === grid[r - 1][c - 1]) score += 3;
  }
  return score + Math.floor(Math.abs(dark * 20 - n * n * 10) / (n * n)) * 10;
}

/** The modules of the code: rows of 0 and 1, without the quiet zone. */
export function qrMatrix(text) {
  const bytes = Buffer.from(String(text), 'utf8');
  const version = BLOCKS.findIndex((block, v) => v && bytes.length <= block[1] * block[2] + block[3] * (block[2] + 1) - (v < 10 ? 2 : 3));
  if (!bytes.length || version < 0) throw new Error('Text does not fit in the QR code');
  const n = version * 4 + 17, grid = Array.from({ length: n }, () => new Array(n).fill(null)), set = (r, c, value) => { if (r >= 0 && c >= 0 && r < n && c < n) grid[r][c] = Number(value); };
  const square = (row, column, reach) => { for (let r = -reach; r <= reach; r++) for (let c = -reach; c <= reach; c++) { const ring = Math.max(Math.abs(r), Math.abs(c)); set(row + r, column + c, ring !== reach - (reach === 4 ? 0 : 1) && ring !== (reach === 4 ? 2 : -1)); } };
  square(3, 3, 4); square(3, n - 4, 4); square(n - 4, 3, 4);
  for (const row of [6, ...ALIGN[version]]) for (const column of [6, ...ALIGN[version]]) if (version > 1 && grid[row][column] === null) square(row, column, 2);
  for (let i = 8; i < n - 8; i++) { if (grid[6][i] === null) set(6, i, i % 2 === 0); if (grid[i][6] === null) set(i, 6, i % 2 === 0); }
  const format = mask => {
    // Error correction M is 00, so the five format bits are the mask alone.
    let rest = mask << 10; for (let i = 4; i >= 0; i--) if (rest >> i + 10 & 1) rest ^= 0x537 << i;
    const value = (mask << 10 | rest) ^ 0x5412, bit = i => value >> i & 1;
    for (let i = 0; i < 15; i++) {
      if (i < 8) set(8, n - 1 - i, bit(i)); else set(n - 15 + i, 8, bit(i));
      if (i < 6) set(i, 8, bit(i)); else if (i < 8) set(i + 1, 8, bit(i)); else if (i === 8) set(8, 7, bit(i)); else set(8, 14 - i, bit(i));
    }
    set(n - 8, 8, 1);
  };
  format(0);
  if (version >= 7) {
    let rest = version << 12; for (let i = 5; i >= 0; i--) if (rest >> i + 12 & 1) rest ^= 0x1f25 << i;
    const value = version << 12 | rest;
    for (let i = 0; i < 18; i++) { const r = Math.floor(i / 3), c = n - 11 + i % 3; set(r, c, value >> i & 1); set(c, r, value >> i & 1); }
  }
  const free = grid.map(row => row.map(value => value === null)), data = codewords(bytes, version);
  let at = 0;
  for (let right = n - 1, up = true; right > 0; right -= 2, up = !up) {
    if (right === 6) right--;
    for (let step = 0; step < n; step++) for (const c of [right, right - 1]) { const r = up ? n - 1 - step : step; if (free[r][c]) { grid[r][c] = data[at >> 3] >> 7 - at % 8 & 1; at++; } }
  }
  let best = null;
  MASKS.forEach((mask, id) => {
    format(id);
    const tried = grid.map((row, r) => row.map((value, c) => free[r][c] && mask(r, c) === 0 ? value ^ 1 : value)), score = penalty(tried);
    if (!best || score < best.score) best = { score, tried };
  });
  return best.tried;
}

/** One path over a white square with the four-module quiet zone; the page puts it into an <svg>. */
export function qrSvg(text) {
  const grid = qrMatrix(text), size = grid.length + 8;
  let path = '';
  grid.forEach((row, r) => row.forEach((dark, c) => { if (dark && !row[c - 1]) { let run = 1; while (row[c + run]) run++; path += `M${c + 4} ${r + 4}h${run}v1h-${run}z`; } }));
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges"><path fill="#fff" d="M0 0h${size}v${size}H0z"/><path fill="#000" d="${path}"/></svg>`;
}
