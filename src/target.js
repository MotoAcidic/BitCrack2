'use strict';

const fs = require('fs');
const readline = require('readline');
const keys = require('./keys');
const { segwitV0P2WPKHToHash160 } = require('./bech32');

// Both address types this tool can ever match against ultimately reduce to
// "hash160 of a public key" - P2PKH directly, native SegWit v0 P2WPKH via a
// different text encoding of the exact same hash160. Returns null (never
// throws) for anything else: P2SH ("3..." - hash160 of a *script*, not a
// pubkey, so unreachable by a plain-pubkey search except for the specific
// P2SH-wrapped-SegWit template, which isn't implemented here) and
// bech32m/taproot (v1+, no single-pubkey hash160 at all).
function addressToHash160OrNull(address) {
  try {
    return keys.addressToHash160(address).toString('hex');
  } catch (_) {
    const viaBech32 = segwitV0P2WPKHToHash160(address);
    return viaBech32 ? viaBech32.toString('hex') : null;
  }
}

// Build the set of target hash160s (lowercase hex) to compare candidates
// against. Accepts P2PKH/native-SegWit addresses and/or raw hash160 hex
// directly. Strict - throws immediately on the first address that isn't a
// supported type, since this path is for a small, deliberately-typed list
// where a typo should surface right away, not get silently dropped.
// Can return an empty set (e.g. when the only targets will come from a
// separate --address-file merged in afterward) - it's the caller's job to
// reject an empty set once every source has actually been merged in.
function buildTargetSet({ addresses = [], hash160s = [] }) {
  const set = new Set();
  for (const address of addresses) {
    const hash160 = addressToHash160OrNull(address);
    if (!hash160) {
      throw new Error(`"${address}" isn't a supported address type (P2PKH or native SegWit/bech32 only - not P2SH "3...", not taproot "bc1p...").`);
    }
    set.add(hash160);
  }
  for (const h of hash160s) {
    const cleaned = h.startsWith('0x') ? h.slice(2) : h;
    if (!/^[0-9a-fA-F]{40}$/.test(cleaned)) {
      throw new Error(`Invalid hash160 "${h}": expected 40 hex characters`);
    }
    set.add(cleaned.toLowerCase());
  }
  return set;
}

// Same address-type support as buildTargetSet, but lenient - for a bulk
// third-party list (e.g. a "funded addresses" dump, potentially gigabytes
// and tens of millions of lines - addresses.loyce.club's full dumps are
// this size in practice) where most lines will legitimately be a type this
// tool can't search for (P2SH, taproot), and the whole load shouldn't fail
// just because of that. Each non-empty line's first whitespace/comma-
// separated token is treated as the address (some such lists append a
// balance after it) - returns the matched hash160s plus how many lines
// were skipped, rather than throwing.
//
// Streamed line-by-line rather than fs.readFileSync().split() - reading a
// multi-GB file into one JS string (then splitting it into a second huge
// array, then a third array of matched addresses that nothing even used)
// is exactly what crashed the app on a real 1.6GB list: 3+ copies of the
// file's content alive in memory at once was enough to blow well past
// Node's heap limit. Streaming holds only the current line at a time.
function parseAddressFile(filePath) {
  return new Promise((resolve, reject) => {
    const hash160s = new Set();
    let skipped = 0;
    const rl = readline.createInterface({
      input: fs.createReadStream(filePath),
      crlfDelay: Infinity
    });
    rl.on('line', (line) => {
      const token = line.trim().split(/[\s,]+/)[0];
      if (!token) return;
      const hash160 = addressToHash160OrNull(token);
      if (hash160) hash160s.add(hash160);
      else skipped++;
    });
    rl.on('close', () => resolve({ hash160s, skipped }));
    rl.on('error', reject);
  });
}

module.exports = { buildTargetSet, parseAddressFile, addressToHash160OrNull };
