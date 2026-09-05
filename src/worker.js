'use strict';

const { parentPort, workerData } = require('worker_threads');
const keys = require('./keys');
const { randomBigIntInRange } = require('./random');

const PROGRESS_BATCH = 4096;

const { workerId, from, to, current, mode, targetHash160s, reportIntervalMs } = workerData;

const fromBig = BigInt(from);
const toBig = BigInt(to);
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

async function runSequential() {
  let currentKey = startBig;
  if (currentKey > toBig) return;

  let pubKey = keys.pubKeyFromPrivKey(keys.bigIntToPrivKeyBuffer(currentKey), true);
  let sinceReport = 0;
  let lastReportAt = Date.now();

  while (currentKey <= toBig) {
    const match = checkMatch(currentKey, pubKey);
    if (match !== null) {
      reportFound(match);
      return;
    }

    sinceReport++;
    if (sinceReport >= PROGRESS_BATCH) {
      await yieldToEventLoop();
      if (stopRequested) return;

      const now = Date.now();
      if (now - lastReportAt >= reportIntervalMs || currentKey + 1n > toBig) {
        reportProgress(currentKey, sinceReport);
        sinceReport = 0;
        lastReportAt = now;
      }
    }

    const nextKey = currentKey + 1n;
    if (nextKey > toBig) break;
    pubKey = keys.nextPubKey(pubKey);
    currentKey = nextKey;
  }
  reportProgress(toBig, sinceReport);
}

async function runRandom() {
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
