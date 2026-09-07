'use strict';

const fs = require('fs');
const readline = require('readline');
const keys = require('./keys');
const { segwitV0P2WPKHToHash160 } = require('./bech32');
const { TargetIndex, TargetIndexBuilder } = require('./targetIndex');

// Cache file lives next to the source list, named after it - so re-running
// against the same big file (very likely: someone testing a custom list
// probably runs it once per puzzle they try) skips the expensive parse+sort
// entirely after the first time. Invalidated by comparing mtimes, not
// stored inside the cache itself, to keep TargetIndex's own file format
// (targetIndex.js) minimal.
function cachePathFor(filePath) {
  return `${filePath}.bitcrack2-index-cache`;
}

function loadCacheIfFresh(filePath) {
  const cachePath = cachePathFor(filePath);
  try {
    const sourceStat = fs.statSync(filePath);
    const cacheStat = fs.statSync(cachePath);
    if (cacheStat.mtimeMs < sourceStat.mtimeMs) return null; // source changed since - stale
    return TargetIndex.loadFromFile(cachePath);
  } catch (_) {
    return null; // no cache yet, or unreadable/corrupt - caller rebuilds
  }
}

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

// Streams a bulk third-party address list (potentially gigabytes, tens of
// millions of lines - addresses.loyce.club's real dumps are this size)
// line-by-line into an existing builder rather than ever loading the file
// into one JS string/array (that's exactly what crashed the app against a
// real 1.6GB list: several full copies of the file's content alive in
// memory simultaneously). Each non-empty line's first whitespace/comma-
// separated token is treated as the address (some such lists append a
// balance after it); unsupported/blank lines are skipped and counted
// rather than failing the whole load, since most lines in a large
// third-party list will legitimately be a type this tool can't search for.
function streamAddressFileInto(builder, filePath) {
  return new Promise((resolve, reject) => {
    let skipped = 0;
    const rl = readline.createInterface({
      input: fs.createReadStream(filePath),
      crlfDelay: Infinity
    });
    rl.on('line', (line) => {
      const token = line.trim().split(/[\s,]+/)[0];
      if (!token) return;
      const hash160 = addressToHash160OrNull(token);
      if (hash160) builder.addHex(hash160);
      else skipped++;
    });
    rl.on('close', () => resolve(skipped));
    rl.on('error', reject);
  });
}

// Builds the full target index from every source at once: a small,
// deliberately-typed --address/--hash160 list (strict - throws on the
// first unsupported/invalid entry, since a typo here should be obvious
// right away) and, optionally, a bulk third-party file (lenient - see
// streamAddressFileInto above). Everything ends up in one TargetIndex
// regardless of source - not a plain Set, which has a hard ~16.7 million
// element ceiling that a real large address dump can exceed (hit this for
// real against an actual addresses.loyce.club file) - see targetIndex.js.
async function buildTargetIndex({ addresses = [], hash160s = [], addressFile } = {}) {
  // Caching only applies to the "just a bulk file, nothing else" case - the
  // common one (a custom target list run as-is) and the one actually worth
  // caching (a manual --address list is already instant either way). If a
  // file is combined with manual entries too, this falls through to a full
  // rebuild every time - correct, just not cache-accelerated for that rarer
  // combination, to avoid needing to invalidate on both the file *and* the
  // manual list's content.
  if (addressFile && addresses.length === 0 && hash160s.length === 0) {
    const cached = loadCacheIfFresh(addressFile);
    if (cached) return { index: cached, skipped: null, fromCache: true };
  }

  const builder = new TargetIndexBuilder();

  for (const address of addresses) {
    const hash160 = addressToHash160OrNull(address);
    if (!hash160) {
      throw new Error(`"${address}" isn't a supported address type (P2PKH or native SegWit/bech32 only - not P2SH "3...", not taproot "bc1p...").`);
    }
    builder.addHex(hash160);
  }
  for (const h of hash160s) {
    const cleaned = h.startsWith('0x') ? h.slice(2) : h;
    if (!/^[0-9a-fA-F]{40}$/.test(cleaned)) {
      throw new Error(`Invalid hash160 "${h}": expected 40 hex characters`);
    }
    builder.addHex(cleaned.toLowerCase());
  }

  let skipped = 0;
  if (addressFile) {
    skipped = await streamAddressFileInto(builder, addressFile);
  }

  const index = builder.build();

  if (addressFile && addresses.length === 0 && hash160s.length === 0) {
    try {
      index.saveToFile(cachePathFor(addressFile));
    } catch (_) {
      // Not writable there (read-only media, permissions) - fine, this
      // just means the next run rebuilds from source again instead of
      // hitting the cache.
    }
  }

  return { index, skipped, fromCache: false };
}

// Lightweight streaming count for a quick "here's what's in this file"
// preview (the GUI's file picker shows this before the user commits to
// starting a search) - just counters, no accumulation into any structure,
// so it's cheap regardless of file size and skips the sort/dedup that
// actually building a TargetIndex needs (real work for tens of millions of
// entries). Doesn't dedupe, so the count is an upper bound on the true
// unique target count - fine for a preview; buildTargetIndex above does
// the exact, deduplicated version once a search actually starts.
function countAddressFile(filePath) {
  return new Promise((resolve, reject) => {
    let matched = 0;
    let skipped = 0;
    const rl = readline.createInterface({
      input: fs.createReadStream(filePath),
      crlfDelay: Infinity
    });
    rl.on('line', (line) => {
      const token = line.trim().split(/[\s,]+/)[0];
      if (!token) return;
      if (addressToHash160OrNull(token)) matched++;
      else skipped++;
    });
    rl.on('close', () => resolve({ matched, skipped }));
    rl.on('error', reject);
  });
}

// BitCrack's own GPU binary takes targets as address *text* via its `-i
// FILE` flag (one per line), not hash160 - and it only ever generates and
// compares legacy P2PKH ("1...") address text itself, so bech32/P2SH/
// taproot entries in a source list are something it can never match
// regardless of key, and a raw --hash160 has no address text to give it at
// all. This streams addresses/addressFile straight through to a plain
// address-per-line file, keeping only entries keys.addressToHash160()
// accepts (P2PKH), and counts everything else as skipped rather than
// converting to hash160 or deduplicating - both would need an in-memory
// structure again, and BitCrack tolerates duplicate/unknown lines in its
// own -i file just fine (it skips and reports invalid ones itself), so
// there's nothing to gain by doing that work twice.
function writeGpuAddressFile({ addresses = [], addressFile } = {}, outputPath) {
  return new Promise((resolve, reject) => {
    const out = fs.createWriteStream(outputPath);
    let written = 0;
    let skipped = 0;

    function tryWrite(token) {
      try {
        keys.addressToHash160(token);
      } catch (_) {
        skipped++;
        return true;
      }
      written++;
      return out.write(`${token}\n`);
    }

    for (const address of addresses) tryWrite(address);

    if (!addressFile) {
      out.end(() => resolve({ written, skipped }));
      return;
    }

    const rl = readline.createInterface({
      input: fs.createReadStream(addressFile),
      crlfDelay: Infinity
    });
    rl.on('line', (line) => {
      const token = line.trim().split(/[\s,]+/)[0];
      if (!token) return;
      if (!tryWrite(token)) rl.pause();
    });
    out.on('drain', () => rl.resume());
    rl.on('close', () => out.end(() => resolve({ written, skipped })));
    rl.on('error', reject);
  });
}

module.exports = { buildTargetIndex, countAddressFile, addressToHash160OrNull, writeGpuAddressFile };
