'use strict';

// Standalone correctness check for the crypto pipeline (privkey -> pubkey ->
// hash160 -> address/WIF, and the incremental EC point-add path used by the
// sequential search). No test framework - just asserts and a process exit
// code, run via `npm run selftest`.

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const keys = require('../src/keys');
const { rangeForPuzzle, splitRange, rotatedSegments } = require('../src/range');
const { splitSegments, totalLength } = require('../src/segments');
const { buildTargetSet } = require('../src/target');
const { segwitV0P2WPKHToHash160 } = require('../src/bech32');
const { getPuzzle } = require('../src/puzzles');
const checkpoint = require('../src/checkpoint');

function test(name, fn) {
  try {
    fn();
    console.log(`ok - ${name}`);
  } catch (err) {
    console.error(`FAIL - ${name}`);
    console.error(err);
    process.exitCode = 1;
  }
}

test('private key 1 derives the known puzzle #1 address', () => {
  const d = keys.derive(1n);
  assert.strictEqual(d.addressCompressed, '1BgGZ9tcN4rm9KBzDn7KprQz87SZ26SAMH');
  assert.strictEqual(d.privateKeyHex.length, 64);
});

test('nextPubKey (EC point-add) matches direct scalar multiplication', () => {
  let pubKey = keys.pubKeyFromPrivKey(keys.bigIntToPrivKeyBuffer(1000n), true);
  for (let i = 1n; i <= 50n; i++) {
    pubKey = keys.nextPubKey(pubKey);
    const direct = keys.pubKeyFromPrivKey(keys.bigIntToPrivKeyBuffer(1000n + i), true);
    assert.strictEqual(Buffer.from(pubKey).toString('hex'), Buffer.from(direct).toString('hex'));
  }
});

test('address -> hash160 -> address round-trips', () => {
  const address = keys.derive(12345n).addressCompressed;
  const h160 = keys.addressToHash160(address);
  assert.strictEqual(h160.length, 20);
  assert.strictEqual(keys.hash160ToAddress(h160), address);
});

test('buildTargetSet matches the hash160 of the address it was built from', () => {
  const address = keys.derive(999n).addressCompressed;
  const target = buildTargetSet({ addresses: [address] });
  const h160 = keys.addressToHash160(address).toString('hex');
  assert.ok(target.has(h160), 'target set should contain the hash160 as lowercase hex');
});

test('rangeForPuzzle covers [2^(n-1), 2^n - 1]', () => {
  const { start, end } = rangeForPuzzle(71);
  assert.strictEqual(start, 2n ** 70n);
  assert.strictEqual(end, 2n ** 71n - 1n);
});

test('splitRange covers the full range exactly once, no gaps or overlaps', () => {
  const start = 1n;
  const end = 1000003n; // deliberately not evenly divisible by the worker count
  const chunks = splitRange(start, end, 7);
  let cursor = start;
  let total = 0n;
  for (const chunk of chunks) {
    assert.strictEqual(chunk.start, cursor, 'chunks must be contiguous');
    total += chunk.end - chunk.start + 1n;
    cursor = chunk.end + 1n;
  }
  assert.strictEqual(cursor - 1n, end, 'chunks must cover up to the range end');
  assert.strictEqual(total, end - start + 1n, 'chunks must cover every key exactly once');
});

test('data/puzzles.json has the correct address for puzzles #1 and #71', () => {
  assert.strictEqual(getPuzzle(1).address, '1BgGZ9tcN4rm9KBzDn7KprQz87SZ26SAMH');
  assert.strictEqual(getPuzzle(71).address, '1PWo3JeB9jrGwfHDNpdGK54CRas7fsVzXU');
});

test('data/puzzles.json has all 160 puzzles with no duplicate addresses', () => {
  const addresses = new Set();
  for (let i = 1; i <= 160; i++) {
    const puzzle = getPuzzle(i);
    assert.ok(!addresses.has(puzzle.address), `duplicate address at puzzle #${i}`);
    addresses.add(puzzle.address);
  }
});

// Flattens a chunk list (each chunk = array of {from,to} parts) into the
// full ordered list of real keys it covers, for exhaustiveness checks below.
function coveredKeys(chunks) {
  const keys_ = [];
  for (const parts of chunks) {
    for (const part of parts) {
      for (let k = part.from; k <= part.to; k++) keys_.push(k);
    }
  }
  return keys_;
}

test('splitSegments on a single segment matches splitRange exactly (1 part per chunk)', () => {
  const start = 1n;
  const end = 1000003n;
  const chunks = splitSegments([{ from: start, to: end }], 7);
  const viaSplitRange = splitRange(start, end, 7);
  assert.strictEqual(chunks.length, viaSplitRange.length);
  chunks.forEach((parts, i) => {
    assert.strictEqual(parts.length, 1, 'single-segment input should never fragment a chunk');
    assert.strictEqual(parts[0].from, viaSplitRange[i].start);
    assert.strictEqual(parts[0].to, viaSplitRange[i].end);
  });
});

test('splitSegments over multiple segments covers every key exactly once, in order', () => {
  const segments = [
    { from: 100n, to: 149n }, // 50 keys
    { from: 500n, to: 519n }, // 20 keys
    { from: 1n, to: 9n } // 9 keys
  ];
  const chunks = splitSegments(segments, 6);
  const got = coveredKeys(chunks);
  const expected = [];
  for (const seg of segments) for (let k = seg.from; k <= seg.to; k++) expected.push(k);
  assert.strictEqual(got.length, expected.length);
  for (let i = 0; i < expected.length; i++) {
    assert.strictEqual(got[i], expected[i], `key at position ${i} should match the segments' concatenation order`);
  }
  assert.strictEqual(BigInt(got.length), totalLength(segments));
});

test('rotatedSegments + splitSegments covers the whole range exactly once for many random pivots/worker counts', () => {
  const start = 1000n;
  const end = 1000n + 9973n; // arbitrary, not a power of 2, not evenly divisible
  const total = end - start + 1n;
  const trials = [
    { pivot: start, workers: 4 },
    { pivot: start + 1n, workers: 4 },
    { pivot: end, workers: 4 },
    { pivot: start + total / 2n, workers: 5 },
    { pivot: start + 1234n, workers: 13 },
    { pivot: end - 1n, workers: 7 }
  ];
  for (const { pivot, workers } of trials) {
    const segments = rotatedSegments(start, end, pivot);
    const chunks = splitSegments(segments, workers);
    const covered = new Set(coveredKeys(chunks).map((k) => k.toString()));
    assert.strictEqual(BigInt(covered.size), total, `pivot=${pivot} workers=${workers}: expected ${total} unique keys, got ${covered.size}`);
    for (let k = start; k <= end; k++) {
      assert.ok(covered.has(k.toString()), `pivot=${pivot} workers=${workers}: missing key ${k}`);
    }
  }
});

test('checkpoint.load migrates a legacy (pre-rotation) checkpoint transparently', () => {
  const tmpPath = path.join(os.tmpdir(), `bitcrack2-legacy-checkpoint-${process.pid}.json`);
  fs.writeFileSync(tmpPath, JSON.stringify({
    label: 'legacytest',
    start: '1',
    end: '1000',
    mode: 'sequential',
    workers: [{ from: '1', to: '500', current: '200' }, { from: '501', to: '1000', current: '501' }]
  }));
  try {
    const loaded = checkpoint.load(tmpPath);
    assert.strictEqual(loaded.pivot, 1n, 'legacy checkpoints have no pivot - should default to start (no rotation)');
    assert.strictEqual(loaded.workers.length, 2);
    assert.deepStrictEqual(loaded.workers[0].parts, [{ from: 1n, to: 500n }]);
    assert.strictEqual(loaded.workers[0].current, 200n);
  } finally {
    fs.unlinkSync(tmpPath);
  }
});

test('segwitV0P2WPKHToHash160 matches BIP173\'s official test vector', () => {
  // https://github.com/bitcoin/bips/blob/master/bip-0173.mediawiki - "Test vectors" section.
  const hash160 = segwitV0P2WPKHToHash160('BC1QW508D6QEJXTDG4Y5R3ZARVARY0C5XW7KV8F3T4');
  assert.strictEqual(hash160.length, 20);
  assert.strictEqual(hash160.toString('hex'), '751e76e8199196d454941c45d1b3a323f1433bd6');
});

test('segwitV0P2WPKHToHash160 rejects a corrupted checksum', () => {
  const corrupted = 'BC1QW508D6QEJXTDG4Y5R3ZARVARY0C5XW7KV8F3U'; // last char changed
  assert.strictEqual(segwitV0P2WPKHToHash160(corrupted), null);
});

test('segwitV0P2WPKHToHash160 rejects a testnet address (wrong hrp)', () => {
  assert.strictEqual(segwitV0P2WPKHToHash160('tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx'), null);
});

if (process.exitCode) {
  console.error('\nSelf-test FAILED');
} else {
  console.log('\nSelf-test passed');
}
