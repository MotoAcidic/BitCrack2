'use strict';

const { parentPort, workerData } = require('worker_threads');
const keys = require('./keys');
const { randomBigIntInRange } = require('./random');
const distributed = require('./distributed');
const gpuWorker = require('./gpuWorker');
const { TargetIndex } = require('./targetIndex');

const PROGRESS_BATCH = 4096;

const { workerId, mode, targetIndexShareable, reportIntervalMs, isDistributed, isGpu } = workerData;
// Rehydrated from a SharedArrayBuffer, not cloned - every CPU worker thread
// reads the exact same underlying memory instead of each getting its own
// full copy, which matters once a target list runs into the tens of
// millions of entries (a real addresses.loyce.club-sized list). See
// targetIndex.js for why this isn't a plain Set.
const targetIndex = targetIndexShareable ? TargetIndex.fromShareable(targetIndexShareable) : null;

// Real, contiguous BigInt sub-ranges to process in order (usually 1; more
// than 1 only for a worker whose assignment straddles a rotation wrap-point
// or a reshard boundary). random mode gets a single part spanning the full
// sampling range - it doesn't walk `parts` sequentially like sequential mode.
// Not used at all in distributed mode - chunks come from Supabase instead.
let workerParts;
let startBig;
if (!isDistributed) {
  workerParts = workerData.parts.map((p) => ({ from: BigInt(p.from), to: BigInt(p.to) }));
  startBig = BigInt(workerData.current);
}

let stopRequested = false;
parentPort.on('message', (msg) => {
  if (msg && msg.type === 'stop') stopRequested = true;
});

// Yield to the event loop so the 'stop' message above actually gets a chance
// to run - a tight synchronous loop would otherwise never see it.
function yieldToEventLoop() {
  return new Promise((resolve) => setImmediate(resolve));
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function checkMatch(privKeyBigInt, pubKeyCompressed) {
  const hashes = keys.pubKeyToHash160(pubKeyCompressed);
  // Compares raw 20-byte buffers directly - no hex-string conversion (and
  // allocation) per candidate key needed now that matching is a binary
  // search over raw bytes instead of a Set<string> lookup.
  if (targetIndex.has(hashes.compressed)) {
    return privKeyBigInt;
  }
  if (targetIndex.has(hashes.uncompressed)) {
    return privKeyBigInt;
  }
  return null;
}

function reportFound(privKeyBigInt) {
  parentPort.postMessage({ type: 'found', workerId, ...keys.derive(privKeyBigInt) });
}

function reportProgress(currentPos, keysChecked) {
  parentPort.postMessage({
    type: 'progress',
    workerId,
    current: currentPos.toString(),
    keysChecked
  });
}

// Scans [fromKey, toKey] inclusive via incremental EC point-addition.
// Returns 'found' | 'stopped' | 'done'. Reports its own progress/batching so
// the caller just needs to react to the outcome.
async function scanRange(fromKey, toKey, reportState) {
  if (fromKey > toKey) return 'done';

  let currentKey = fromKey;
  let pubKey = keys.pubKeyFromPrivKey(keys.bigIntToPrivKeyBuffer(currentKey), true);

  while (currentKey <= toKey) {
    const match = checkMatch(currentKey, pubKey);
    if (match !== null) {
      reportFound(match);
      return 'found';
    }

    reportState.sinceReport++;
    if (reportState.sinceReport >= PROGRESS_BATCH) {
      await yieldToEventLoop();
      if (stopRequested) {
        reportProgress(currentKey, reportState.sinceReport);
        reportState.sinceReport = 0;
        return 'stopped';
      }

      const now = Date.now();
      if (now - reportState.lastReportAt >= reportIntervalMs || currentKey + 1n > toKey) {
        reportProgress(currentKey, reportState.sinceReport);
        reportState.sinceReport = 0;
        reportState.lastReportAt = now;
      }
    }

    const nextKey = currentKey + 1n;
    if (nextKey > toKey) break;
    pubKey = keys.nextPubKey(pubKey);
    currentKey = nextKey;
  }
  return 'done';
}

async function runSequential() {
  const reportState = { sinceReport: 0, lastReportAt: Date.now() };

  // Find the part `current` falls in (or the next not-yet-done part) -
  // parts before it are already fully covered from a prior run/resume.
  const startPartIdx = workerParts.findIndex((p) => p.to >= startBig);
  if (startPartIdx === -1) return; // nothing left to do

  for (let i = startPartIdx; i < workerParts.length; i++) {
    const part = workerParts[i];
    const from = i === startPartIdx && startBig > part.from ? startBig : part.from;
    const outcome = await scanRange(from, part.to, reportState);
    if (outcome !== 'done') return; // found or stopped - already reported
    if (reportState.sinceReport > 0) {
      reportProgress(part.to, reportState.sinceReport);
      reportState.sinceReport = 0;
      reportState.lastReportAt = Date.now();
    }
  }
}

async function runRandom() {
  const { from: fromBig, to: toBig } = workerParts[0];
  let sinceReport = 0;
  let lastReportAt = Date.now();
  let lastPos = fromBig;

  while (!stopRequested) {
    const candidate = randomBigIntInRange(fromBig, toBig);
    const pubKey = keys.pubKeyFromPrivKey(keys.bigIntToPrivKeyBuffer(candidate), true);
    const match = checkMatch(candidate, pubKey);
    if (match !== null) {
      reportFound(match);
      return;
    }
    lastPos = candidate;

    sinceReport++;
    if (sinceReport >= PROGRESS_BATCH) {
      await yieldToEventLoop();
      if (stopRequested) return;

      const now = Date.now();
      if (now - lastReportAt >= reportIntervalMs) {
        reportProgress(lastPos, sinceReport);
        sinceReport = 0;
        lastReportAt = now;
      }
    }
  }
}

// Repeatedly claims a chunk from Supabase, scans it, reports it done, and
// claims the next one - until there's nothing left to claim (the run is
// solved, possibly by another machine entirely, or fully claimed out) or
// this worker is told to stop. A crashed/killed process just means this
// chunk's lease expires and another worker (this machine or another one)
// picks it up later - no coordination needed beyond the DB itself.
async function runDistributed() {
  const config = { url: workerData.supabaseUrl, key: workerData.supabaseKey };
  const { runId, workerIdString, leaseSeconds } = workerData;

  // No per-worker "online" message here - all workers start at the same
  // instant, so N of them posting individually is both redundant with the
  // single "Started searching ... N workers" alert main() already sends
  // and, worse, an instant burst that blows through Discord's rate limit.

  while (!stopRequested) {
    let claims;
    try {
      // Requests a batch of exactly 1 - same RPC a GPU worker uses to
      // claim many zones at once (see gpuWorker.js), just asking for the
      // smallest possible batch. Drawing from the identical zone-index
      // space either way is what guarantees a CPU worker and a GPU worker
      // on the same run can never be handed overlapping keys.
      claims = await distributed.claimNextBatch(config, runId, workerIdString, leaseSeconds, 1);
    } catch (err) {
      parentPort.postMessage({ type: 'distributed-error', workerId, message: `claim failed: ${err.message}` });
      await sleep(5000);
      continue;
    }

    if (claims.length === 0) {
      parentPort.postMessage({ type: 'exhausted', workerId });
      return;
    }
    const claim = claims[0];

    const reportState = { sinceReport: 0, lastReportAt: Date.now() };
    const outcome = await scanRange(claim.from, claim.to, reportState);

    if (outcome === 'found' || outcome === 'stopped') return; // already reported

    if (reportState.sinceReport > 0) {
      reportProgress(claim.to, reportState.sinceReport);
    }
    try {
      await distributed.completeChunkBatch(config, [claim.claimId], workerIdString);
    } catch (err) {
      parentPort.postMessage({ type: 'distributed-error', workerId, message: `completeChunk failed: ${err.message}` });
      // Not fatal - if this keeps failing the lease will eventually expire
      // and another worker (or this one) will just redo the chunk.
    }
  }
}

// Delegates the actual search to a BitCrack subprocess instead of scanning
// in JS - see gpuWorker.js for the subprocess/output-parsing details. Uses
// the exact same claim/complete/found reporting shape as runDistributed()
// above so main.js doesn't need to know or care whether a given worker is
// CPU or GPU.
async function runGpu() {
  const config = { url: workerData.supabaseUrl, key: workerData.supabaseKey };
  const { runId, workerIdString, leaseSeconds, batchZones, bitcrackPath, gpuDeviceId, targetAddress, targetsFile, workDir } = workerData;

  const outcome = await gpuWorker.runGpuDistributed({
    bitcrackPath,
    deviceId: gpuDeviceId,
    runId,
    workerIdString,
    leaseSeconds,
    batchZones,
    targetAddress,
    targetsFile,
    supabaseConfig: config,
    workDir,
    reportProgress: (keysChecked) => reportProgress(0n, Number(keysChecked)),
    reportFound: (privKeyBigInt) => reportFound(privKeyBigInt),
    isStopRequested: () => stopRequested
  });

  if (outcome === 'exhausted') {
    parentPort.postMessage({ type: 'exhausted', workerId });
  } else if (outcome === 'error') {
    parentPort.postMessage({ type: 'distributed-error', workerId, message: `GPU device ${gpuDeviceId} stopped due to an error - see local logs` });
  }
}

(async () => {
  if (isGpu) {
    await runGpu();
  } else if (isDistributed) {
    await runDistributed();
  } else if (mode === 'random') {
    await runRandom();
  } else {
    await runSequential();
  }
  // The message listener on parentPort keeps this worker thread's event loop
  // alive indefinitely, so explicitly exit once the search is done/stopped.
  process.exit(0);
})();
