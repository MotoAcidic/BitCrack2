'use strict';

// Standalone correctness check for the crypto pipeline (privkey -> pubkey ->
// hash160 -> address/WIF, and the incremental EC point-add path used by the
// sequential search). No test framework - just asserts and a process exit
// code, run via `npm run selftest`.

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const keys = require('../src/keys');
const { rangeForPuzzle, splitRange, rotatedSegments, fullKeyspaceRange } = require('../src/range');
const { splitSegments, totalLength } = require('../src/segments');
const { buildTargetIndex, writeGpuAddressFile } = require('../src/target');
const { TargetIndex, TargetIndexBuilder } = require('../src/targetIndex');
const { segwitV0P2WPKHToHash160 } = require('../src/bech32');
const { getPuzzle } = require('../src/puzzles');
const checkpoint = require('../src/checkpoint');
const { groupContiguousRanges } = require('../src/gpuWorker');

// Async so a test can `await` (buildTargetIndex is async - it can stream a
// file) without every other, purely-synchronous test needing to change -
// awaiting a plain non-promise return value resolves immediately, so this
// works transparently either way.
async function test(name, fn) {
  try {
    await fn();
    console.log(`ok - ${name}`);
  } catch (err) {
    console.error(`FAIL - ${name}`);
    console.error(err);
    process.exitCode = 1;
  }
}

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

async function main() {
  await test('private key 1 derives the known puzzle #1 address', () => {
    const d = keys.derive(1n);
    assert.strictEqual(d.addressCompressed, '1BgGZ9tcN4rm9KBzDn7KprQz87SZ26SAMH');
    assert.strictEqual(d.privateKeyHex.length, 64);
  });

  await test('nextPubKey (EC point-add) matches direct scalar multiplication', () => {
    let pubKey = keys.pubKeyFromPrivKey(keys.bigIntToPrivKeyBuffer(1000n), true);
    for (let i = 1n; i <= 50n; i++) {
      pubKey = keys.nextPubKey(pubKey);
      const direct = keys.pubKeyFromPrivKey(keys.bigIntToPrivKeyBuffer(1000n + i), true);
      assert.strictEqual(Buffer.from(pubKey).toString('hex'), Buffer.from(direct).toString('hex'));
    }
  });

  await test('address -> hash160 -> address round-trips', () => {
    const address = keys.derive(12345n).addressCompressed;
    const h160 = keys.addressToHash160(address);
    assert.strictEqual(h160.length, 20);
    assert.strictEqual(keys.hash160ToAddress(h160), address);
  });

  await test('buildTargetIndex matches the hash160 of the address it was built from', async () => {
    const address = keys.derive(999n).addressCompressed;
    const { index } = await buildTargetIndex({ addresses: [address] });
    const h160 = keys.addressToHash160(address);
    assert.ok(index.has(h160), 'target index should contain the address\'s raw hash160 bytes');
  });

  await test('buildTargetIndex throws on an unsupported address type', async () => {
    await assert.rejects(
      () => buildTargetIndex({ addresses: ['3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy'] }), // P2SH
      /isn't a supported address type/
    );
  });

  await test('TargetIndexBuilder/TargetIndex: dedupes, finds every member, rejects non-members', () => {
    const builder = new TargetIndexBuilder();
    const members = [];
    for (let i = 0; i < 2000; i++) {
      const h = crypto.randomBytes(20);
      members.push(h);
      builder.add(h);
    }
    builder.add(members[10]); // deliberate duplicate
    builder.addHex(members[20].toString('hex')); // duplicate via the hex path
    const index = builder.build();
    assert.strictEqual(index.count, 2000, 'duplicates should be deduped away');
    for (const h of members) assert.ok(index.has(h), `missing member ${h.toString('hex')}`);
    for (let i = 0; i < 500; i++) {
      assert.ok(!index.has(crypto.randomBytes(20)), 'a random 20 bytes should essentially never collide with a member');
    }
  });

  await test('TargetIndex survives a SharedArrayBuffer round-trip (simulates handing it to a worker_thread)', () => {
    const builder = new TargetIndexBuilder();
    const h = crypto.randomBytes(20);
    builder.add(h);
    const index = builder.build();
    const rehydrated = TargetIndex.fromShareable(index.toShareable());
    assert.strictEqual(rehydrated.count, index.count);
    assert.ok(rehydrated.has(h));
  });

  await test('buildTargetIndex streams a bulk --address-file leniently (skips unsupported/blank lines, counts them)', async () => {
    const tmpPath = path.join(os.tmpdir(), `bitcrack2-addrfile-${process.pid}.txt`);
    const good1 = keys.derive(111n).addressCompressed;
    const good2 = keys.derive(222n).addressCompressed;
    fs.writeFileSync(tmpPath, [
      good1,
      '', // blank line - skipped silently, not counted
      '3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy 50000', // P2SH with a trailing balance column - unsupported, counted
      good2,
      'not-an-address' // unsupported, counted
    ].join('\n'));
    try {
      const { index, skipped } = await buildTargetIndex({ addressFile: tmpPath });
      assert.strictEqual(index.count, 2, 'only the two supported addresses should have been indexed');
      assert.strictEqual(skipped, 2, 'the P2SH line and the garbage line should both be counted as skipped');
      assert.ok(index.has(keys.addressToHash160(good1)));
      assert.ok(index.has(keys.addressToHash160(good2)));
    } finally {
      fs.unlinkSync(tmpPath);
      fs.rmSync(`${tmpPath}.bitcrack2-index-cache`, { force: true });
    }
  });

  await test('buildTargetIndex caches a bulk file and invalidates the cache when the source changes', async () => {
    const tmpPath = path.join(os.tmpdir(), `bitcrack2-addrfile-cache-${process.pid}.txt`);
    const cachePath = `${tmpPath}.bitcrack2-index-cache`;
    const good1 = keys.derive(333n).addressCompressed;
    const good2 = keys.derive(444n).addressCompressed;
    try {
      fs.writeFileSync(tmpPath, `${good1}\n`);
      const first = await buildTargetIndex({ addressFile: tmpPath });
      assert.strictEqual(first.fromCache, false, 'first build should not claim to be from cache');
      assert.strictEqual(first.index.count, 1);
      assert.ok(fs.existsSync(cachePath), 'a cache file should have been written next to the source');

      const second = await buildTargetIndex({ addressFile: tmpPath });
      assert.strictEqual(second.fromCache, true, 'an unchanged source file should hit the cache');
      assert.strictEqual(second.index.count, 1);
      assert.ok(second.index.has(keys.addressToHash160(good1)));

      // Modify the source and bump its mtime forward - the cache (written
      // before this point) must not be trusted anymore.
      fs.writeFileSync(tmpPath, `${good1}\n${good2}\n`);
      const future = new Date(Date.now() + 5000);
      fs.utimesSync(tmpPath, future, future);
      const third = await buildTargetIndex({ addressFile: tmpPath });
      assert.strictEqual(third.fromCache, false, 'a modified source file must not hit the stale cache');
      assert.strictEqual(third.index.count, 2, 'the rebuilt index should reflect the modified file, not the stale cache');
    } finally {
      fs.rmSync(tmpPath, { force: true });
      fs.rmSync(cachePath, { force: true });
    }
  });

  await test('writeGpuAddressFile keeps only legacy P2PKH addresses, from both --address and --address-file', async () => {
    const tmpAddrFile = path.join(os.tmpdir(), `bitcrack2-gpu-src-${process.pid}.txt`);
    const outPath = path.join(os.tmpdir(), `bitcrack2-gpu-out-${process.pid}.txt`);
    const p2pkhFromFile = keys.derive(555n).addressCompressed;
    const p2pkhFromAddresses = keys.derive(666n).addressCompressed;
    const bech32 = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';
    const p2sh = '3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy';
    try {
      fs.writeFileSync(tmpAddrFile, `${p2pkhFromFile}\n${bech32}\n${p2sh}\ngarbage\n\n`);
      const { written, skipped } = await writeGpuAddressFile(
        { addresses: [p2pkhFromAddresses], addressFile: tmpAddrFile },
        outPath
      );
      assert.strictEqual(written, 2, 'both legacy P2PKH addresses (one from --address, one from the file) should be written');
      assert.strictEqual(skipped, 3, 'bech32, P2SH, and garbage should all be skipped - BitCrack\'s GPU search can only ever match P2PKH address text');
      const lines = fs.readFileSync(outPath, 'utf8').trim().split('\n');
      assert.deepStrictEqual(lines.sort(), [p2pkhFromAddresses, p2pkhFromFile].sort(), 'output file should contain exactly the two usable addresses, one per line');
    } finally {
      fs.rmSync(tmpAddrFile, { force: true });
      fs.rmSync(outPath, { force: true });
    }
  });

  await test('groupContiguousRanges merges adjacent zones (out of order) into one span', () => {
    const rows = [
      { claimId: 3, from: 20n, to: 29n },
      { claimId: 1, from: 0n, to: 9n },
      { claimId: 2, from: 10n, to: 19n }
    ];
    const groups = groupContiguousRanges(rows);
    assert.strictEqual(groups.length, 1, 'three back-to-back zones should merge into a single contiguous span');
    assert.deepStrictEqual(groups[0], { from: 0n, to: 29n, claimIds: [1, 2, 3] });
  });

  await test('groupContiguousRanges keeps a gap as two separate spans', () => {
    const rows = [
      { claimId: 1, from: 0n, to: 9n },
      { claimId: 2, from: 10n, to: 19n },
      // gap: zone [20,29] isn't in this batch (e.g. claimed by someone else)
      { claimId: 3, from: 30n, to: 39n }
    ];
    const groups = groupContiguousRanges(rows);
    assert.strictEqual(groups.length, 2, 'a gap between zones must not be merged into one BitCrack range - that would scan/complete keys this worker never actually claimed');
    assert.deepStrictEqual(groups[0], { from: 0n, to: 19n, claimIds: [1, 2] });
    assert.deepStrictEqual(groups[1], { from: 30n, to: 39n, claimIds: [3] });
  });

  await test('groupContiguousRanges handles a single reclaimed zone and an empty batch', () => {
    assert.deepStrictEqual(groupContiguousRanges([{ claimId: 7, from: 100n, to: 104n }]), [{ from: 100n, to: 104n, claimIds: [7] }]);
    assert.deepStrictEqual(groupContiguousRanges([]), []);
  });

  await test('fullKeyspaceRange spans every valid secp256k1 private key', () => {
    const { start, end } = fullKeyspaceRange();
    assert.strictEqual(start, 1n);
    // secp256k1's group order minus 1 - the highest valid private key.
    assert.strictEqual(end, 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364140n);
  });

  await test('rangeForPuzzle covers [2^(n-1), 2^n - 1]', () => {
    const { start, end } = rangeForPuzzle(71);
    assert.strictEqual(start, 2n ** 70n);
    assert.strictEqual(end, 2n ** 71n - 1n);
  });

  await test('splitRange covers the full range exactly once, no gaps or overlaps', () => {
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

  await test('data/puzzles.json has the correct address for puzzles #1 and #71', () => {
    assert.strictEqual(getPuzzle(1).address, '1BgGZ9tcN4rm9KBzDn7KprQz87SZ26SAMH');
    assert.strictEqual(getPuzzle(71).address, '1PWo3JeB9jrGwfHDNpdGK54CRas7fsVzXU');
  });

  await test('data/puzzles.json has all 160 puzzles with no duplicate addresses', () => {
    const addresses = new Set();
    for (let i = 1; i <= 160; i++) {
      const puzzle = getPuzzle(i);
      assert.ok(!addresses.has(puzzle.address), `duplicate address at puzzle #${i}`);
      addresses.add(puzzle.address);
    }
  });

  await test('splitSegments on a single segment matches splitRange exactly (1 part per chunk)', () => {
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

  await test('splitSegments over multiple segments covers every key exactly once, in order', () => {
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

  await test('rotatedSegments + splitSegments covers the whole range exactly once for many random pivots/worker counts', () => {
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

  await test('checkpoint.load migrates a legacy (pre-rotation) checkpoint transparently', () => {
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

  await test('segwitV0P2WPKHToHash160 matches BIP173\'s official test vector', () => {
    // https://github.com/bitcoin/bips/blob/master/bip-0173.mediawiki - "Test vectors" section.
    const hash160 = segwitV0P2WPKHToHash160('BC1QW508D6QEJXTDG4Y5R3ZARVARY0C5XW7KV8F3T4');
    assert.strictEqual(hash160.length, 20);
    assert.strictEqual(hash160.toString('hex'), '751e76e8199196d454941c45d1b3a323f1433bd6');
  });

  await test('segwitV0P2WPKHToHash160 rejects a corrupted checksum', () => {
    const corrupted = 'BC1QW508D6QEJXTDG4Y5R3ZARVARY0C5XW7KV8F3U'; // last char changed
    assert.strictEqual(segwitV0P2WPKHToHash160(corrupted), null);
  });

  await test('segwitV0P2WPKHToHash160 rejects a testnet address (wrong hrp)', () => {
    assert.strictEqual(segwitV0P2WPKHToHash160('tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx'), null);
  });

  if (process.exitCode) {
    console.error('\nSelf-test FAILED');
  } else {
    console.log('\nSelf-test passed');
  }
}

main();
