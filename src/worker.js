'use strict';

const { parentPort, workerData } = require('worker_threads');
const keys = require('./keys');
const { randomBigIntInRange } = require('./random');

const PROGRESS_BATCH = 4096;

const { workerId, parts, current, mode, targetHash160s, reportIntervalMs } = workerData;

// Real, contiguous BigInt sub-ranges to process in order (usually 1; more
// than 1 only for a worker whose assignment straddles a rotation wrap-point
// or a reshard boundary). random mode gets a single part spanning the full
// sampling range - it doesn't walk `parts` sequentially like sequential mode.
const workerParts = parts.map((p) => ({ from: BigInt(p.from), to: BigInt(p.to) }));
const startBig = BigInt(current);
const targetSet = new Set(targetHash160s);

let stopRequested = false;
parentPort.on('message', (msg) => {
  if (msg && msg.type === 'stop') stopRequested = true;
});

// Yield to the event loop so the 'stop' message above actually gets a chance
// to run - a tight synchronous loop would otherwise never see it.
function yieldToEventLoop() {
  return new Promise((resolve) => setImmediate(resolve));
}

function checkMatch(privKeyBigInt, pubKeyCompressed) {
  const hashes = keys.pubKeyToHash160(pubKeyCompressed);
  if (targetSet.has(hashes.compressed.toString('hex'))) {
    return privKeyBigInt;
  }
  if (targetSet.has(hashes.uncompressed.toString('hex'))) {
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

(async () => {
  if (mode === 'random') {
    await runRandom();
  } else {
    await runSequential();
  }
  // The message listener on parentPort keeps this worker thread's event loop
  // alive indefinitely, so explicitly exit once the search is done/stopped.
  process.exit(0);
})();
