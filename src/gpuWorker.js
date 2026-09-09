'use strict';

// Drives BitCrack (https://github.com/brichard19/BitCrack) as a subprocess,
// wired into the same Supabase claim/complete/solved flow the CPU path
// uses. Built directly from BitCrack's actual source (KeyFinder/main.cpp,
// KeyFinderLib/KeyFinder.cpp), not just its README, since the README
// doesn't document the exact output formats:
//   - found-key line written to -o file: "<address> <privateKeyHex> <WIF> <publicKeyHex>"
//     (only the first two fields are used - see the split(' ') below)
//   - process exits on its own once --keyspace START:END is exhausted or a
//     match is found - no need to manage an indefinitely-running process
// Verified end-to-end against a real cuBitCrack.exe build on an actual
// RTX 4070 Super: --keyspace hex format (no "0x" prefix), the progress-line
// regex, and the found-file format all matched on the first real run.
//
// Claims a BATCH of zones per round (claim_next_batch in sql/schema.sql)
// from the exact same claims table/zone-index space CPU workers use on the
// same run, rather than a separate GPU-only run with its own much bigger
// chunk_size (the earlier approach) - that made each GPU zone efficient to
// scan, but meant CPU and GPU pools had zero visibility into each other's
// completed work and could genuinely rescan the same keys. Batching lets a
// GPU worker still get one big contiguous range per BitCrack invocation
// (worth doing - a BitCrack process has real fixed per-invocation overhead,
// CUDA context init and starting-point generation, that dominates
// wall-clock time if the claimed range is too small) while drawing from
// literally the same table a CPU worker on the same run does.
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const distributed = require('./distributed');

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// A claim_next_batch result isn't guaranteed to be one contiguous span -
// the reclaim path only ever returns one zone, and the near-exhaustion
// fallback can return fewer zones than requested or non-adjacent ones (see
// sql/schema.sql). Sorts by from_key and groups adjacent zones (this
// group's last to_key + 1 === the next zone's from_key) so each group can
// be scanned as one BitCrack --keyspace invocation and completed together -
// never assumes the whole batch is one span, which would risk scanning (or
// worse, marking "done") keys nobody actually claimed for this worker.
function groupContiguousRanges(rows) {
  const sorted = [...rows].sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));
  const groups = [];
  for (const row of sorted) {
    const last = groups[groups.length - 1];
    if (last && last.to + 1n === row.from) {
      last.to = row.to;
      last.claimIds.push(row.claimId);
    } else {
      groups.push({ from: row.from, to: row.to, claimIds: [row.claimId] });
    }
  }
  return groups;
}

// BitCrack prints a periodic line like:
//   "GeForce RTX 4070 Super   1024/12282MB | 1 target 850.12 MKey/s (1,244,659,712 total) [00:01:58]"
// Extracts the cumulative "total" count so progress can be reported as a
// delta since the last line, matching how the CPU workers report batches.
function parseProgressLine(line) {
  const match = line.match(/\(([\d,]+) total\)/);
  return match ? BigInt(match[1].replace(/,/g, '')) : null;
}

// Runs BitCrack against one contiguous range (a single zone, or several
// merged by groupContiguousRanges above). Resolves 'found' | 'stopped' | 'done'.
// Exactly one of targetAddress (single address) or targetsFile (BitCrack's
// own `-i FILE`, one address per line - it skips/reports invalid lines
// itself) must be given.
function runBitcrackOverRange({ bitcrackPath, deviceId, targetAddress, targetsFile, from, to, resultsFile, onProgress, isStopRequested }) {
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

// Repeatedly claims a batch of zones, runs BitCrack over each contiguous
// group within it, reports/completes as it goes, and claims the next batch
// - the GPU equivalent of worker.js's runDistributed(). batchZones is
// computed by the caller (bin/solve.js) from the run's actual chunk_size,
// targeting a good total-keys-per-BitCrack-invocation regardless of what
// chunk_size the run happens to have been created with. Resolves 'found' |
// 'stopped' | 'exhausted' | 'error'.
async function runGpuDistributed({
  bitcrackPath, deviceId, runId, workerIdString, leaseSeconds, batchZones, targetAddress, targetsFile,
  supabaseConfig, workDir, reportProgress, reportFound, isStopRequested
}) {
  const resultsFile = path.join(workDir, `bitcrack-results-gpu${deviceId}-${process.pid}.txt`);

  while (!isStopRequested()) {
    let claims;
    try {
      claims = await distributed.claimNextBatch(supabaseConfig, runId, workerIdString, leaseSeconds, batchZones);
    } catch (err) {
      console.error(`GPU ${deviceId}: claim failed: ${err.message}`);
      await sleep(5000);
      continue;
    }
    if (claims.length === 0) return 'exhausted';

    for (const group of groupContiguousRanges(claims)) {
      if (isStopRequested()) return 'stopped';

      if (fs.existsSync(resultsFile)) fs.unlinkSync(resultsFile);

      let outcome;
      try {
        outcome = await runBitcrackOverRange({
          bitcrackPath,
          deviceId,
          targetAddress,
          targetsFile,
          from: group.from,
          to: group.to,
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

      // outcome === 'done' - this group fully scanned, no match
      try {
        await distributed.completeChunkBatch(supabaseConfig, group.claimIds, workerIdString);
      } catch (err) {
        console.error(`GPU ${deviceId}: completeChunkBatch failed: ${err.message}`);
      }
    }
  }
  return 'stopped';
}

module.exports = { runGpuDistributed, parseProgressLine, groupContiguousRanges };
