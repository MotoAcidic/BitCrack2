'use strict';

const fs = require('fs');
const path = require('path');

// Every machine-specific secret this tool uses (Supabase, Discord webhooks)
// lives in one place - config/local.json, gitignored - so moving to a new
// machine, or handing this project to someone else, is "copy one file"
// instead of hunting down several env vars. If the file is missing (e.g. a
// fresh clone from someone you gave this to), everything here just falls
// back to env vars or "not configured" - no crash either way. An explicit
// CLI flag always wins over both. See config/local.example.json for the
// shape.
const CONFIG_PATH = path.join(__dirname, '..', 'config', 'local.json');

let cache; // undefined = not loaded yet, {} = loaded but file doesn't exist
function load() {
  if (cache === undefined) {
    cache = fs.existsSync(CONFIG_PATH) ? JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')) : {};
  }
  return cache;
}

// Returns { url, key, source } or null if neither the file nor env vars
// have both pieces set.
function resolveSupabase() {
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
  const config = load();
  if (config.discordWebhooks && config.discordWebhooks.solved) {
    return { url: config.discordWebhooks.solved, source: 'config/local.json' };
  }
  if (process.env.DISCORD_SOLVED_WEBHOOK_URL) {
    return { url: process.env.DISCORD_SOLVED_WEBHOOK_URL, source: 'DISCORD_SOLVED_WEBHOOK_URL' };
  }
  return null;
}

module.exports = { resolveSupabase, resolveLogWebhook, resolveSolvedWebhook };
