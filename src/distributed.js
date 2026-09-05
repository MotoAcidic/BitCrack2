'use strict';

const https = require('https');
const { URL } = require('url');

// Thin REST/RPC client for the Supabase schema in sql/schema.sql. Deliberately
// plain `https` rather than the @supabase/supabase-js SDK - this project's
// dependency footprint stays minimal (matches the same choice made for the
// Discord webhook in alert.js), and all we need is a handful of RPC POSTs.

function request(baseUrl, apiKey, path, body) {
  return new Promise((resolve, reject) => {
    const target = new URL(path, baseUrl);
    const payload = JSON.stringify(body);
    const req = https.request(
      {
        hostname: target.hostname,
        path: target.pathname + target.search,
        method: 'POST',
        headers: {
          apikey: apiKey,
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
          Prefer: 'return=representation',
          'Content-Length': Buffer.byteLength(payload)
        },
        timeout: 15000
      },
      (res) => {
        let data = '';
        res.on('data', (chunk) => { data += chunk; });
        res.on('end', () => {
          if (res.statusCode >= 200 && res.statusCode < 300) {
            try {
              resolve(data ? JSON.parse(data) : null);
            } catch (err) {
              reject(new Error(`Bad JSON from Supabase: ${err.message}`));
            }
          } else {
            reject(new Error(`Supabase ${path} failed: HTTP ${res.statusCode} ${data}`));
          }
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('Supabase request timed out')));
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

function rpc(config, fn, args) {
  return request(config.url, config.key, `/rest/v1/rpc/${fn}`, args);
}

// Upserts the run row if it doesn't already exist (does nothing if it does -
// so the first machine to start a given puzzle/range "creates" the run and
// every later machine/process just joins it). Uses PostgREST's upsert with
// on_conflict + ignore-duplicates via a plain POST with Prefer header.
function ensureRun(config, { id, start, end, chunkSize, targetHash160s }) {
  return new Promise((resolve, reject) => {
    const target = new URL('/rest/v1/puzzle_runs', config.url);
    const payload = JSON.stringify([{
      id,
      start_key: start.toString(),
      end_key: end.toString(),
      chunk_size: chunkSize.toString(),
      target_hash160s: targetHash160s
    }]);
    const req = https.request(
      {
        hostname: target.hostname,
        path: target.pathname + '?on_conflict=id',
        method: 'POST',
        headers: {
          apikey: config.key,
          Authorization: `Bearer ${config.key}`,
          'Content-Type': 'application/json',
          Prefer: 'resolution=ignore-duplicates',
          'Content-Length': Buffer.byteLength(payload)
        },
        timeout: 15000
      },
      (res) => {
        res.resume();
        if (res.statusCode >= 200 && res.statusCode < 300) resolve();
        else reject(new Error(`ensureRun failed: HTTP ${res.statusCode}`));
      }
    );
    req.on('timeout', () => req.destroy(new Error('Supabase request timed out')));
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

function getRun(config, id) {
  return new Promise((resolve, reject) => {
    const target = new URL(`/rest/v1/puzzle_runs?id=eq.${encodeURIComponent(id)}&select=*`, config.url);
    https.get(
      {
        hostname: target.hostname,
        path: target.pathname + target.search,
        headers: { apikey: config.key, Authorization: `Bearer ${config.key}` },
        timeout: 15000
      },
      (res) => {
        let data = '';
        res.on('data', (chunk) => { data += chunk; });
        res.on('end', () => {
          if (res.statusCode >= 200 && res.statusCode < 300) {
            const rows = JSON.parse(data);
            resolve(rows[0] || null);
          } else {
            reject(new Error(`getRun failed: HTTP ${res.statusCode} ${data}`));
          }
        });
      }
    ).on('error', reject).on('timeout', function () { this.destroy(new Error('Supabase request timed out')); });
  });
}

// Returns { claimId, from, to } (BigInt from/to) or null if there's nothing
// left to claim (run solved, or fully claimed out to end_key).
async function claimNextChunk(config, runId, workerId, leaseSeconds) {
  const rows = await rpc(config, 'claim_next_chunk', {
    p_run_id: runId,
    p_worker_id: workerId,
    p_lease_seconds: leaseSeconds
  });
  if (!rows || rows.length === 0) return null;
  const row = rows[0];
  return { claimId: row.claim_id, from: BigInt(row.from_key), to: BigInt(row.to_key) };
}

function completeChunk(config, claimId, workerId) {
  return rpc(config, 'complete_chunk', { p_claim_id: claimId, p_worker_id: workerId });
}

// Returns true only if this call is the one that actually flipped the flag
// (i.e. this machine/process is the authoritative first finder).
async function markSolved(config, runId, workerId) {
  const result = await rpc(config, 'mark_solved', { p_run_id: runId, p_worker_id: workerId });
  return result === true;
}

// Returns { zonesClaimed, zonesDone, keysClaimed } (keysClaimed as a BigInt -
// there's no monotonic cursor to read progress from once zone selection is
// random, so this is a live aggregate over the claims table instead).
async function getProgress(config, runId) {
  const rows = await rpc(config, 'run_progress', { p_run_id: runId });
  const row = rows[0];
  return {
    zonesClaimed: row.zones_claimed,
    zonesDone: row.zones_done,
    keysClaimed: BigInt(row.keys_claimed)
  };
}

module.exports = { ensureRun, getRun, claimNextChunk, completeChunk, markSolved, getProgress };
