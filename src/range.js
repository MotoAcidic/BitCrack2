'use strict';

// secp256k1's group order - every valid private key is in [1, ORDER - 1].
// Used as the default range for a "search everything" random/lottery run
// (--mode random with no --puzzle/--start/--end given) - not 2^256 - 1,
// which is very slightly past the last valid key.
const SECP256K1_ORDER = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141n;

function fullKeyspaceRange() {
  return { start: 1n, end: SECP256K1_ORDER - 1n };
}

// Puzzle N covers private keys [2^(N-1), 2^N - 1].
function rangeForPuzzle(n) {
  const puzzleNum = BigInt(n);
  if (puzzleNum < 1n || puzzleNum > 256n) {
    throw new Error(`Puzzle number must be between 1 and 256, got ${n}`);
  }
  const start = puzzleNum === 1n ? 1n : 2n ** (puzzleNum - 1n);
  const end = 2n ** puzzleNum - 1n;
  return { start, end };
}

function parseHexBigInt(value, label) {
  const cleaned = value.startsWith('0x') || value.startsWith('0X') ? value : `0x${value}`;
  try {
    const parsed = BigInt(cleaned);
    if (parsed < 0n) throw new Error('negative');
    return parsed;
  } catch (err) {
    throw new Error(`Could not parse ${label} "${value}" as a hex integer`);
  }
}

// Split [start, end] into `count` contiguous, non-overlapping sub-ranges,
// covering every key exactly once (the remainder is spread over the first
// few chunks so total coverage is exact).
function splitRange(start, end, count) {
  const total = end - start + 1n;
  const chunks = [];
  const base = total / BigInt(count);
  const remainder = total % BigInt(count);
  let cursor = start;
  for (let i = 0; i < count; i++) {
    const size = base + (BigInt(i) < remainder ? 1n : 0n);
    if (size <= 0n) continue;
    const chunkStart = cursor;
    const chunkEnd = cursor + size - 1n;
    chunks.push({ start: chunkStart, end: chunkEnd });
    cursor = chunkEnd + 1n;
  }
  return chunks;
}

// Express [start, end] as a sequence of segments starting at `pivot` and
// wrapping back around to cover [start, pivot-1] - the whole range, in the
// same total order-independent coverage, just not starting at `start`.
// Order never affects coverage/success odds; this only decorrelates a fresh
// run from anyone else who defaults to starting at the low end of the range.
function rotatedSegments(start, end, pivot) {
  if (pivot < start || pivot > end) {
    throw new Error(`pivot ${pivot} is outside [${start}, ${end}]`);
  }
  if (pivot === start) return [{ from: start, to: end }];
  return [
    { from: pivot, to: end },
    { from: start, to: pivot - 1n }
  ];
}

module.exports = {
  rangeForPuzzle,
  parseHexBigInt,
  splitRange,
  rotatedSegments,
  fullKeyspaceRange
};
