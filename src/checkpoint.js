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

function load(filePath) {
  if (!fs.existsSync(filePath)) return null;
  const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  return {
    ...raw,
    start: BigInt(raw.start),
    end: BigInt(raw.end),
    workers: raw.workers.map((w) => ({
      from: BigInt(w.from),
      to: BigInt(w.to),
      current: BigInt(w.current)
    }))
  };
}

function defaultPathFor(puzzleOrLabel) {
  return path.join(process.cwd(), `checkpoint.${puzzleOrLabel}.json`);
}

module.exports = { save, load, defaultPathFor };
