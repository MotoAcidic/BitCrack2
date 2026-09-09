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

// Creates the run row if it doesn't already exist (does nothing if it does -
// so the first machine to start a given puzzle/range "creates" the run and
// every later machine/process just joins it). Goes through the ensure_run
// RPC (SECURITY DEFINER) rather than a direct table insert - the anon/
// publishable key baked into a distributed build has no direct table
// access at all once RLS is on, by design.
async function ensureRun(config, { id, start, end, chunkSize, targetHash160s }) {
  await rpc(config, 'ensure_run', {
    p_id: id,
    p_start_key: start.toString(),
    p_end_key: end.toString(),
    p_chunk_size: chunkSize.toString(),
    p_target_hash160s: targetHash160s
  });
}

// Same reasoning as ensureRun - goes through the get_run RPC instead of a
// direct table select.
async function getRun(config, id) {
  const rows = await rpc(config, 'get_run', { p_id: id });
  return rows[0] || null;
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

// Batch version of claimNextChunk - hands out up to batchZones zones from
// the SAME zone-index space claimNextChunk uses (same run, same claims
// table), not a separate pool. Returns an array of { claimId, from, to }
// (BigInt from/to), possibly fewer than batchZones, possibly non-
// contiguous (see sql/schema.sql's claim_next_batch) - callers must sort
// and group by adjacency rather than assuming the array is one span; see
// gpuWorker.js's groupContiguousRanges. Empty array means nothing left to
// claim (run solved, or fully claimed out).
async function claimNextBatch(config, runId, workerId, leaseSeconds, batchZones) {
  const rows = await rpc(config, 'claim_next_batch', {
    p_run_id: runId,
    p_worker_id: workerId,
    p_lease_seconds: leaseSeconds,
    p_batch_zones: batchZones
  });
  return (rows || []).map((row) => ({ claimId: row.claim_id, from: BigInt(row.from_key), to: BigInt(row.to_key) }));
}

function completeChunkBatch(config, claimIds, workerId) {
  return rpc(config, 'complete_chunk_batch', { p_claim_ids: claimIds, p_worker_id: workerId });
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

// Registers/updates this worker's presence - which run it's working on and
// (optionally) which BTC address it'd like paid out if it's the one that
// finds a match. Called once at startup by every distributed worker so
// "who's working on what" reflects every contributor, not just ones who
// happened to also provide a payout address.
function checkInContributor(config, workerId, runId, payoutAddress) {
  return rpc(config, 'check_in_contributor', { p_worker_id: workerId, p_run_id: runId, p_payout_address: payoutAddress || null });
}

module.exports = {
  ensureRun,
  getRun,
  claimNextChunk,
  completeChunk,
  claimNextBatch,
  completeChunkBatch,
  markSolved,
  getProgress,
  checkInContributor
};
