'use strict';

const fs = require('fs');
const path = require('path');
const { findBundledBitcrack } = require('./bitcrackBundle');

// Every machine-specific secret this tool uses (Supabase, Discord webhooks)
// lives in one place - config/local.json, gitignored - so moving to a new
// machine, or handing this project to someone else, is "copy one file"
// instead of hunting down several env vars. If the file is missing (e.g. a
// fresh clone from someone you gave this to), everything here just falls
// back to env vars or "not configured" - no crash either way. An explicit
// CLI flag always wins over both. See config/local.example.json for the
// shape.
const CONFIG_PATH = path.join(__dirname, '..', 'config', 'local.json');

// Generated at GUI-build time by scripts/bake-config.js from whichever
// config/local.json was present on the machine that ran the build - bundled
// into the distributed .exe so a recipient can't see or change it (unlike
// config/local.json, which is deliberately per-machine and user-editable).
const BAKED_CONFIG_PATH = path.join(__dirname, '..', 'electron', 'baked-config.json');

let cache; // undefined = not loaded yet, {} = loaded but file doesn't exist
function load() {
  if (cache === undefined) {
    cache = fs.existsSync(CONFIG_PATH) ? JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')) : {};
  }
  return cache;
}

let bakedCache;
function loadBaked() {
  if (bakedCache === undefined) {
    bakedCache = fs.existsSync(BAKED_CONFIG_PATH) ? JSON.parse(fs.readFileSync(BAKED_CONFIG_PATH, 'utf8')) : {};
  }
  return bakedCache;
}

// Returns { url, key, source } or null if nothing has both pieces set.
// Baked config wins first - it's meant to be authoritative/non-editable for
// a distributed build - then the user's own local.json, then env vars.
function resolveSupabase() {
  const baked = loadBaked();
  if (baked.supabase && baked.supabase.url && baked.supabase.key) {
    return { url: baked.supabase.url, key: baked.supabase.key, source: 'baked into this build' };
  }
  const config = load();
  if (config.supabase && config.supabase.url && config.supabase.key) {
    return { url: config.supabase.url, key: config.supabase.key, source: 'config/local.json' };
  }
  if (process.env.SUPABASE_URL && process.env.SUPABASE_KEY) {
    return { url: process.env.SUPABASE_URL, key: process.env.SUPABASE_KEY, source: 'SUPABASE_URL/SUPABASE_KEY env vars' };
  }
  return null;
}

function resolveLogWebhook() {
  const baked = loadBaked();
  if (baked.discordWebhooks && baked.discordWebhooks.log) {
    return { url: baked.discordWebhooks.log, source: 'baked into this build' };
  }
  const config = load();
  if (config.discordWebhooks && config.discordWebhooks.log) {
    return { url: config.discordWebhooks.log, source: 'config/local.json' };
  }
  if (process.env.DISCORD_WEBHOOK_URL) {
    return { url: process.env.DISCORD_WEBHOOK_URL, source: 'DISCORD_WEBHOOK_URL' };
  }
  return null;
}

function resolveSolvedWebhook() {
  const baked = loadBaked();
  if (baked.discordWebhooks && baked.discordWebhooks.solved) {
    return { url: baked.discordWebhooks.solved, source: 'baked into this build' };
  }
  const config = load();
  if (config.discordWebhooks && config.discordWebhooks.solved) {
    return { url: config.discordWebhooks.solved, source: 'config/local.json' };
  }
  if (process.env.DISCORD_SOLVED_WEBHOOK_URL) {
    return { url: process.env.DISCORD_SOLVED_WEBHOOK_URL, source: 'DISCORD_SOLVED_WEBHOOK_URL' };
  }
  return null;
}

// Where BitCrack's built .exe lives. An explicit local override (config/
// local.json or the env var) wins first, for anyone pointing at their own
// build. Otherwise fall back to a binary the app owner bundled into the
// distributed .exe itself (see bitcrackBundle.js/vendor/bitcrack/) - that's
// what lets a recipient use GPU mode with zero setup of their own.
function resolveBitcrackPath() {
  const config = load();
  if (config.bitcrackPath) return config.bitcrackPath;
  if (process.env.BITCRACK_PATH) return process.env.BITCRACK_PATH;
  return findBundledBitcrack();
}

module.exports = { resolveSupabase, resolveLogWebhook, resolveSolvedWebhook, resolveBitcrackPath };
