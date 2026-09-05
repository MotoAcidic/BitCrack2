'use strict';

// Runs before every GUI build (see package.json's gui:build script). Copies
// the Discord webhook URLs and the PUBLIC-safe Supabase config out of
// config/local.json (your own machine's secrets file, gitignored, never
// shipped as-is) into electron/baked-config.json, which DOES get bundled
// into the distributed .exe.
//
// Deliberately bakes config/local.json's `supabasePublic` (url + the
// publishable/anon key), never `supabase` (the secret/service_role key).
// The publishable key only works through the SECURITY DEFINER RPC
// functions in sql/schema.sql (RLS blocks it from touching tables
// directly) - safe to hand to anyone. The secret key bypasses RLS
// entirely and must never be baked into anything distributed.
const fs = require('fs');
const path = require('path');

const localConfigPath = path.join(__dirname, '..', 'config', 'local.json');
const bakedConfigPath = path.join(__dirname, '..', 'electron', 'baked-config.json');

let discordWebhooks = {};
let supabase;
if (fs.existsSync(localConfigPath)) {
  const localConfig = JSON.parse(fs.readFileSync(localConfigPath, 'utf8'));
  if (localConfig.discordWebhooks) {
    discordWebhooks = localConfig.discordWebhooks;
  }
  if (localConfig.supabasePublic && localConfig.supabasePublic.url && localConfig.supabasePublic.publishableKey) {
    supabase = { url: localConfig.supabasePublic.url, key: localConfig.supabasePublic.publishableKey };
  }
}

if (!discordWebhooks.log && !discordWebhooks.solved) {
  console.log('bake-config: no discordWebhooks found in config/local.json - building with none baked in.');
}
if (!supabase) {
  console.log('bake-config: no supabasePublic found in config/local.json - building with distributed mode off.');
}

fs.writeFileSync(bakedConfigPath, JSON.stringify({ discordWebhooks, supabase }, null, 2) + '\n');
console.log(`bake-config: wrote ${bakedConfigPath}`);
