'use strict';

// A third-party address list can run into tens of millions of entries -
// enough to exceed a JS Set's hard maximum size (~16.7 million - hit this
// for real against an actual addresses.loyce.club dump) and, even well
// below that limit, cost far more memory as a Set<string> than necessary
// (every JS string carries real per-object overhead on top of its
// characters, and so does every element of an array of them).
//
// This stores every hash160 as a plain 20-byte slice inside one flat,
// sorted buffer and matches via binary search instead - no element-count
// ceiling (bound only by available memory - a Buffer can hold far more
// than 16.7 million 20-byte entries), and critically, never allocates one
// JS object per address at any point: entries are written directly into
// pre-allocated buffer slots as they're parsed, and even sorting/dedup
// works via a plain index array rather than materializing millions of
// per-entry Buffer objects.
//
// Backed by a SharedArrayBuffer so the finished index can be handed to
// every CPU worker_thread with zero copying - passing a huge plain Buffer
// through workerData instead would give each of N worker threads its own
// full copy, multiplying memory by the worker count.

const fs = require('fs');

const ENTRY_SIZE = 20;
// 4-byte magic + 1-byte format version - lets loadFromFile refuse a file
// that isn't actually one of these caches (or is a future incompatible
// format) instead of misinterpreting arbitrary bytes as hash160 data.
const CACHE_MAGIC = Buffer.from('BCI1');

class TargetIndex {
  // `buffer` must already be sorted ascending by byte value, deduplicated,
  // 20 bytes per entry. Construct via Builder.build() or fromShareable(),
  // not directly.
  constructor(buffer, count) {
    this.buffer = buffer;
    this.count = count;
  }

  has(hash160) {
    let lo = 0;
    let hi = this.count - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const offset = mid * ENTRY_SIZE;
      const cmp = compare20(hash160, 0, this.buffer, offset);
      if (cmp === 0) return true;
      if (cmp < 0) hi = mid - 1;
      else lo = mid + 1;
    }
    return false;
  }

  // Safe to pass through worker_threads workerData with zero copying, as
  // long as the underlying buffer really is a SharedArrayBuffer (true for
  // anything built via Builder.build() below) - a SharedArrayBuffer is
  // shared by reference, unlike a plain ArrayBuffer/Buffer which gets
  // cloned per worker.
  toShareable() {
    return { arrayBuffer: this.buffer.buffer, byteOffset: this.buffer.byteOffset, count: this.count };
  }

  static fromShareable({ arrayBuffer, byteOffset, count }) {
    return new TargetIndex(Buffer.from(arrayBuffer, byteOffset, count * ENTRY_SIZE), count);
  }

  // First `limit` entries as hex strings - for informational storage only
  // (e.g. Supabase's target_hash160s column, which nothing reads back for
  // actual matching logic - a real bulk list can be tens of millions of
  // entries, far too many to usefully store in full in a database column).
  toHexArray(limit = this.count) {
    const n = Math.min(limit, this.count);
    const result = new Array(n);
    for (let i = 0; i < n; i++) {
      result[i] = this.buffer.toString('hex', i * ENTRY_SIZE, (i + 1) * ENTRY_SIZE);
    }
    return result;
  }

  // Dumps the already-sorted data as-is (magic + count header, then the
  // raw bytes) - a plain sequential write/read, so this is fast even at
  // hundreds of MB, unlike rebuilding the index from source (parsing every
  // line and sorting tens of millions of entries can take minutes - see
  // loadOrBuildFromAddressFile in target.js, which is what actually uses
  // this to skip that cost on every re-run against the same big file).
  saveToFile(filePath) {
    const header = Buffer.alloc(CACHE_MAGIC.length + 4);
    CACHE_MAGIC.copy(header, 0);
    header.writeUInt32LE(this.count, CACHE_MAGIC.length);
    const fd = fs.openSync(filePath, 'w');
    try {
      fs.writeSync(fd, header);
      fs.writeSync(fd, this.buffer);
    } finally {
      fs.closeSync(fd);
    }
  }

  static loadFromFile(filePath) {
    const fd = fs.openSync(filePath, 'r');
    try {
      const header = Buffer.alloc(CACHE_MAGIC.length + 4);
      fs.readSync(fd, header, 0, header.length, 0);
      if (!header.subarray(0, CACHE_MAGIC.length).equals(CACHE_MAGIC)) {
        throw new Error('not a TargetIndex cache file');
      }
      const count = header.readUInt32LE(CACHE_MAGIC.length);
      const sab = new SharedArrayBuffer(count * ENTRY_SIZE);
      const data = Buffer.from(sab);
      fs.readSync(fd, data, 0, data.length, header.length);
      return new TargetIndex(data, count);
    } finally {
      fs.closeSync(fd);
    }
  }
}

function compare20(a, aOffset, b, bOffset) {
  for (let i = 0; i < ENTRY_SIZE; i++) {
    const diff = a[aOffset + i] - b[bOffset + i];
    if (diff !== 0) return diff;
  }
  return 0;
}

// Accumulates hash160 entries with no per-entry object allocation - each
// `add`/`addHex` call writes straight into a pre-allocated (growable)
// buffer slot. Call `build()` once at the end to get a sorted,
// deduplicated, SharedArrayBuffer-backed TargetIndex.
class TargetIndexBuilder {
  constructor(initialCapacity = 1024) {
    this._capacity = initialCapacity;
    this._data = Buffer.alloc(this._capacity * ENTRY_SIZE);
    this._count = 0;
  }

  _ensureCapacity(needed) {
    if (needed <= this._capacity) return;
    let newCapacity = this._capacity * 2;
    while (newCapacity < needed) newCapacity *= 2;
    const bigger = Buffer.alloc(newCapacity * ENTRY_SIZE);
    this._data.copy(bigger, 0, 0, this._count * ENTRY_SIZE);
    this._data = bigger;
    this._capacity = newCapacity;
  }

  add(hash160Buffer) {
    this._ensureCapacity(this._count + 1);
    hash160Buffer.copy(this._data, this._count * ENTRY_SIZE);
    this._count++;
  }

  addHex(hex) {
    this._ensureCapacity(this._count + 1);
    this._data.write(hex, this._count * ENTRY_SIZE, ENTRY_SIZE, 'hex');
    this._count++;
  }

  get size() {
    return this._count;
  }

  // Sorts via a plain index array (Uint32Array doesn't support a custom
  // comparator in-place, so this uses a regular array of entry numbers -
  // V8 packs an array of plain integers far more compactly than an array
  // of Buffer objects would be) rather than ever materializing one JS
  // object per hash160 entry.
  build() {
    const count = this._count;
    const data = this._data;
    const order = new Array(count);
    for (let i = 0; i < count; i++) order[i] = i;
    order.sort((a, b) => compare20(data, a * ENTRY_SIZE, data, b * ENTRY_SIZE));

    const sab = new SharedArrayBuffer(count * ENTRY_SIZE);
    const sorted = Buffer.from(sab);
    let uniqueCount = 0;
    for (let i = 0; i < count; i++) {
      const srcOffset = order[i] * ENTRY_SIZE;
      if (uniqueCount > 0 && compare20(data, srcOffset, sorted, (uniqueCount - 1) * ENTRY_SIZE) === 0) {
        continue; // duplicate of the previous (now-adjacent, post-sort) entry
      }
      data.copy(sorted, uniqueCount * ENTRY_SIZE, srcOffset, srcOffset + ENTRY_SIZE);
      uniqueCount++;
    }
    return new TargetIndex(sorted.subarray(0, uniqueCount * ENTRY_SIZE), uniqueCount);
  }
}

module.exports = { TargetIndex, TargetIndexBuilder, ENTRY_SIZE };
