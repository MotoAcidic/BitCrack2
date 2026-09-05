'use strict';

const fs = require('fs');
const path = require('path');

// Optional per-puzzle Discord webhook map (config/webhooks.json, gitignored -
// it holds secrets, unlike data/puzzles.json which is public reference data).
// Missing file just means "no per-puzzle webhooks configured", not an error.
const CONFIG_PATH = path.join(__dirname, '..', 'config', 'webhooks.json');

let cache; // undefined = not loaded yet, null = loaded but file doesn't exist
function loadAll() {
  if (cache === undefined) {
    cache = fs.existsSync(CONFIG_PATH) ? JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')) : null;
  }
  return cache;
}

function getWebhookForPuzzle(n) {
  const all = loadAll();
  return all ? all[String(n)] : undefined;
}

module.exports = { getWebhookForPuzzle };
