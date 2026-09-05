'use strict';

const fs = require('fs');
const path = require('path');

function serialize(state) {
  return JSON.stringify(
    state,
    (_key, value) => (typeof value === 'bigint' ? value.toString() : value),
    2
  );
}

function save(filePath, state) {
  const tmpPath = `${filePath}.tmp-${process.pid}`;
  fs.writeFileSync(tmpPath, serialize(state));
  fs.renameSync(tmpPath, filePath);
}

// A worker's assignment is a list of real {from,to} parts (usually 1) plus
// where it left off. Checkpoints from before per-puzzle rotation/reshard
// existed stored a single {from,to,current} per worker directly - migrate
// those transparently into a single-part list so old progress still resumes
// exactly (pivot defaults to `start`, i.e. no rotation, matching old runs).
function load(filePath) {
  if (!fs.existsSync(filePath)) return null;
  const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  return {
    ...raw,
    start: BigInt(raw.start),
    end: BigInt(raw.end),
    pivot: raw.pivot !== undefined ? BigInt(raw.pivot) : BigInt(raw.start),
    workers: raw.workers.map((w) => {
      const parts = w.parts
        ? w.parts.map((p) => ({ from: BigInt(p.from), to: BigInt(p.to) }))
        : [{ from: BigInt(w.from), to: BigInt(w.to) }];
      return { parts, current: BigInt(w.current) };
    })
  };
}

function defaultPathFor(puzzleOrLabel) {
  return path.join(process.cwd(), `checkpoint.${puzzleOrLabel}.json`);
}

module.exports = { save, load, defaultPathFor };
