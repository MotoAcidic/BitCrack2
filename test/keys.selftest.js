'use strict';

// Standalone correctness check for the crypto pipeline (privkey -> pubkey ->
// hash160 -> address/WIF, and the incremental EC point-add path used by the
// sequential search). No test framework - just asserts and a process exit
// code, run via `npm run selftest`.

const assert = require('assert');
const keys = require('../src/keys');
const { rangeForPuzzle, splitRange } = require('../src/range');
const { buildTargetSet } = require('../src/target');
const { getPuzzle } = require('../src/puzzles');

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

if (process.exitCode) {
  console.error('\nSelf-test FAILED');
} else {
  console.log('\nSelf-test passed');
}
