'use strict';

const fs = require('fs');
const path = require('path');

// Sourced from the Bitcoin puzzle transaction's public target addresses
// (cross-checked: every entry's implied range matches rangeForPuzzle() in
// range.js exactly, and there are no duplicate/malformed addresses). Status
// (solved/unsolved) is a snapshot as of when this file was generated - it
// only changes when someone actually solves a puzzle, but don't treat
// `solved: false` here as a live guarantee; check a tracker if it matters.
const DATA_PATH = path.join(__dirname, '..', 'data', 'puzzles.json');

let cache = null;
function loadAll() {
  if (!cache) {
    const raw = JSON.parse(fs.readFileSync(DATA_PATH, 'utf8'));
    cache = new Map(raw.map((p) => [p.id, p]));
  }
  return cache;
}

function getPuzzle(n) {
  const puzzle = loadAll().get(n);
  if (!puzzle) {
    throw new Error(`No known address for puzzle #${n} (have data for puzzles 1-${loadAll().size})`);
  }
  return puzzle;
}

function getAllPuzzles() {
  return Array.from(loadAll().values()).sort((a, b) => a.id - b.id);
}

module.exports = { getPuzzle, getAllPuzzles };
