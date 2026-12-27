// keccak256 (the original Keccak padding 0x01, as in Ethereum and arl-escrow), not NIST SHA3-256.
// Node's own "sha3-256" differs in the padding byte, so it cannot be used here.

const MASK = (1n << 64n) - 1n;
const RATE = 136;

const rotl = (x, n) => (n === 0 ? x : ((x << BigInt(n)) | (x >> BigInt(64 - n))) & MASK);

// Round constants from the LFSR in the Keccak reference, so no table is typed by hand.
function roundConstants() {
  const bit = (t) => {
    if (t % 255 === 0) return 1;
    let r = 1;
    for (let i = 1; i <= t % 255; i++) {
      r <<= 1;
      if (r & 0x100) r ^= 0x171;
    }
    return r & 1;
  };
  const rcs = [];
  for (let ir = 0; ir < 24; ir++) {
    let rc = 0n;
    for (let j = 0; j <= 6; j++) if (bit(j + 7 * ir)) rc |= 1n << BigInt(2 ** j - 1);
    rcs.push(rc);
  }
  return rcs;
}

// Rotation offsets: lane (x, y) rotates by (t+1)(t+2)/2 for the t-th step of the walk.
function rotationOffsets() {
  const r = Array.from({ length: 5 }, () => new Array(5).fill(0));
  let x = 1;
  let y = 0;
  for (let t = 0; t < 24; t++) {
    r[x][y] = (((t + 1) * (t + 2)) / 2) % 64;
    [x, y] = [y, (2 * x + 3 * y) % 5];
  }
  return r;
}

const RC = roundConstants();
const ROT = rotationOffsets();

function permute(a) {
  for (let round = 0; round < 24; round++) {
    const c = [];
    for (let x = 0; x < 5; x++) c[x] = a[x][0] ^ a[x][1] ^ a[x][2] ^ a[x][3] ^ a[x][4];
    for (let x = 0; x < 5; x++) {
      const d = c[(x + 4) % 5] ^ rotl(c[(x + 1) % 5], 1);
      for (let y = 0; y < 5; y++) a[x][y] ^= d;
    }
    const b = Array.from({ length: 5 }, () => new Array(5).fill(0n));
    for (let x = 0; x < 5; x++)
      for (let y = 0; y < 5; y++) b[y][(2 * x + 3 * y) % 5] = rotl(a[x][y], ROT[x][y]);
    for (let x = 0; x < 5; x++)
      for (let y = 0; y < 5; y++) a[x][y] = b[x][y] ^ (~b[(x + 1) % 5][y] & MASK & b[(x + 2) % 5][y]);
    a[0][0] ^= RC[round];
  }
}

/** @param {Uint8Array} data @returns {Uint8Array} 32 bytes */
export function keccak256(data) {
  const padded = new Uint8Array(Math.ceil((data.length + 1) / RATE) * RATE);
  padded.set(data);
  padded[data.length] ^= 0x01;
  padded[padded.length - 1] ^= 0x80;
  const a = Array.from({ length: 5 }, () => new Array(5).fill(0n));
  for (let off = 0; off < padded.length; off += RATE) {
    for (let i = 0; i < RATE / 8; i++) {
      let lane = 0n;
      for (let k = 7; k >= 0; k--) lane = (lane << 8n) | BigInt(padded[off + i * 8 + k]);
      a[i % 5][Math.floor(i / 5)] ^= lane;
    }
    permute(a);
  }
  const out = new Uint8Array(32);
  for (let i = 0; i < 4; i++) {
    const lane = a[i % 5][Math.floor(i / 5)];
    for (let k = 0; k < 8; k++) out[i * 8 + k] = Number((lane >> BigInt(8 * k)) & 0xffn);
  }
  return out;
}

export const toHex = (bytes) => '0x' + Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

/** keccak256 of a string's UTF-8 bytes, as 0x-prefixed hex. */
export const keccakHex = (text) => toHex(keccak256(new TextEncoder().encode(text)));

/** The reverse of toHex. The 0x prefix is optional. */
export const fromHex = (hex) => Uint8Array.from(String(hex).replace(/^0x/, '').match(/../g) ?? [], (h) => parseInt(h, 16));
