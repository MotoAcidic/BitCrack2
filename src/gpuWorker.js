'use strict';

// Drives BitCrack (https://github.com/brichard19/BitCrack) as a subprocess,
// one claimed zone at a time, wired into the same Supabase claim/complete/
// solved flow the CPU path uses. Built directly from BitCrack's actual
// source (KeyFinder/main.cpp, KeyFinderLib/KeyFinder.cpp), not just its
// README, since the README doesn't document the exact output formats:
//   - found-key line written to -o file: "<address> <privateKeyHex> <WIF> <publicKeyHex>"
//     (only the first two fields are used - see the split(' ') below)
//   - process exits on its own once --keyspace START:END is exhausted or a
//     match is found - no need to manage an indefinitely-running process
// Verified end-to-end against a real cuBitCrack.exe build on an actual
// RTX 4070 Super: --keyspace hex format (no "0x" prefix), the progress-line
// regex, and the found-file format all matched on the first real run.
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const distributed = require('./distributed');

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// BitCrack prints a periodic line like:
//   "GeForce RTX 4070 Super   1024/12282MB | 1 target 850.12 MKey/s (1,244,659,712 total) [00:01:58]"
// Extracts the cumulative "total" count so progress can be reported as a
// delta since the last line, matching how the CPU workers report batches.
function parseProgressLine(line) {
  const match = line.match(/\(([\d,]+) total\)/);
  return match ? BigInt(match[1].replace(/,/g, '')) : null;
}

// Runs BitCrack against exactly one claimed zone. Resolves 'found' | 'stopped' | 'done'.
// Exactly one of targetAddress (single address) or targetsFile (BitCrack's
// own `-i FILE`, one address per line - it skips/reports invalid lines
// itself) must be given.
function runOneZone({ bitcrackPath, deviceId, targetAddress, targetsFile, from, to, resultsFile, onProgress, isStopRequested }) {
  return new Promise((resolve, reject) => {
    const args = [
      '-d', String(deviceId),
      '--keyspace', `${from.toString(16)}:${to.toString(16)}`,
      '--compression', 'both',
      '-o', resultsFile,
      ...(targetsFile ? ['-i', targetsFile] : [targetAddress])
    ];
    // Windows can't exec a .bat/.cmd wrapper directly (spawn EINVAL) without
    // shell interpretation - a real cuBitCrack.exe doesn't need this, but a
    // launcher script (e.g. one that sets env vars first) might be pointed
    // at instead, so handle both rather than assume a raw .exe.
    const needsShell = process.platform === 'win32' && /\.(bat|cmd)$/i.test(bitcrackPath);
    const child = spawn(bitcrackPath, args, { stdio: ['ignore', 'pipe', 'pipe'], shell: needsShell });

    let lastTotal = 0n;
    let buffer = '';
    const handleChunk = (chunk) => {
      buffer += chunk.toString();
      // BitCrack updates its progress line in place using a bare carriage
      // return, not a newline (verified against real output on real
      // hardware - it never emits '\n' between progress updates), so a
      // plain split('\n') here would never see a single one of them until
      // the process exits.
      const lines = buffer.split(/\r\n|\r|\n/);
      buffer = lines.pop();
      for (const line of lines) {
        const total = parseProgressLine(line);
        if (total !== null) {
          if (total > lastTotal) onProgress(total - lastTotal);
          lastTotal = total;
        }
      }
    };
    child.stdout.on('data', handleChunk);
    child.stderr.on('data', handleChunk);

    const stopPoll = setInterval(() => {
      if (isStopRequested()) {
        clearInterval(stopPoll);
        child.kill();
      }
    }, 1000);

    child.on('error', (err) => {
      clearInterval(stopPoll);
      reject(new Error(`Failed to launch BitCrack at "${bitcrackPath}": ${err.message}`));
    });

    child.on('exit', (code, signal) => {
      clearInterval(stopPoll);
      if (signal) {
        resolve('stopped');
        return;
      }
      resolve(fs.existsSync(resultsFile) && fs.statSync(resultsFile).size > 0 ? 'found' : 'done');
    });
  });
}

// Repeatedly claims a zone, runs BitCrack against it, reports the result,
// and claims the next one - the GPU equivalent of worker.js's
// runDistributed(). Resolves 'found' | 'stopped' | 'exhausted' | 'error'.
async function runGpuDistributed({
  bitcrackPath, deviceId, runId, workerIdString, leaseSeconds, targetAddress, targetsFile,
  supabaseConfig, workDir, reportProgress, reportFound, isStopRequested
}) {
  const resultsFile = path.join(workDir, `bitcrack-results-gpu${deviceId}-${process.pid}.txt`);

  while (!isStopRequested()) {
    let claim;
    try {
      claim = await distributed.claimNextChunk(supabaseConfig, runId, workerIdString, leaseSeconds);
    } catch (err) {
      console.error(`GPU ${deviceId}: claim failed: ${err.message}`);
      await sleep(5000);
      continue;
    }
    if (!claim) return 'exhausted';

    if (fs.existsSync(resultsFile)) fs.unlinkSync(resultsFile);

    let outcome;
    try {
      outcome = await runOneZone({
        bitcrackPath,
        deviceId,
        targetAddress,
        targetsFile,
        from: claim.from,
        to: claim.to,
        resultsFile,
        onProgress: reportProgress,
        isStopRequested
      });
    } catch (err) {
      console.error(`GPU ${deviceId}: ${err.message}`);
      return 'error';
    }

    if (outcome === 'stopped') return 'stopped';

    if (outcome === 'found') {
      const line = fs.readFileSync(resultsFile, 'utf8').trim().split('\n')[0];
      const [, privateKeyHex] = line.split(' ');
      reportFound(BigInt('0x' + privateKeyHex));
      return 'found';
    }

    // outcome === 'done' - zone fully scanned, no match
    try {
      await distributed.completeChunk(supabaseConfig, claim.claimId, workerIdString);
    } catch (err) {
      console.error(`GPU ${deviceId}: completeChunk failed: ${err.message}`);
    }
  }
  return 'stopped';
}

module.exports = { runGpuDistributed, parseProgressLine };
