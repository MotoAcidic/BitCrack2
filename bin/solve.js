#!/usr/bin/env node
'use strict';

const os = require('os');
const path = require('path');
const fs = require('fs');
const { Worker } = require('worker_threads');

const { rangeForPuzzle, parseHexBigInt, rotatedSegments } = require('../src/range');
const { splitSegments } = require('../src/segments');
const { randomBigIntInRange } = require('../src/random');
const { buildTargetSet } = require('../src/target');
const checkpoint = require('../src/checkpoint');
const { sendDiscordAlert } = require('../src/alert');
const { getPuzzle } = require('../src/puzzles');
const { getWebhookForPuzzle } = require('../src/webhooks');

const HELP = `
BitCrack2 - bounded-range Bitcoin puzzle key search

Usage:
  node bin/solve.js --puzzle <n> [options]
  node bin/solve.js --start <hex> --end <hex> --hash160 <hex> [options]

Range (pick one):
  --puzzle <n>          Search puzzle #n's range: [2^(n-1), 2^n - 1]
                          Its target address is looked up automatically from
                          data/puzzles.json - no need to pass --address too.
  --start <hex>         Range start, hex (with --end)
  --end <hex>           Range end, hex (with --start)

Target (required with --start/--end; optional with --puzzle, which fills
this in automatically unless you override it):
  --address <addr>      P2PKH address to match (repeatable)
  --hash160 <hex>       Raw hash160 to match, 40 hex chars (repeatable)

Options:
  --mode <sequential|random>   Search strategy (default: sequential)
  --workers <n>                 Worker threads (default: all CPU cores = ${os.cpus().length})
  --checkpoint <path>            Checkpoint file (default: ./checkpoint.<puzzle-or-range>.json)
  --resume                       Fail loudly if no checkpoint is found (otherwise optional -
                                    an existing checkpoint is auto-resumed by default)
  --fresh                        Ignore any existing checkpoint and start over from --start
  --no-rotate                    Fresh sequential runs start at a random point in the range by
                                    default (then wrap around) so you're not scanning the exact
                                    same low end as everyone else's default run - this disables
                                    that and starts at --start like before. No effect on --resume
                                    (the original run's starting point is already fixed) or on
                                    --mode random (already uniform regardless of start point).
  --reshard                      When resuming, redistribute the checkpoint's remaining
                                    (not yet scanned) work across a new --workers count instead
                                    of leaving it split however many workers it was saved with.
                                    Use this after moving to a machine with a different core
                                    count. Requires both an existing checkpoint and --workers.
  --report-interval <ms>          Progress print/checkpoint-save interval (default: 5000)
  --discord-webhook <url>          Discord webhook to notify on a match or a worker crash.
                                    Precedence: this flag > config/webhooks.json[<puzzle>]
                                    (--puzzle runs only) > DISCORD_WEBHOOK_URL env var.
                                    config/webhooks.json lets different puzzles alert to
                                    different channels; see config/webhooks.example.json.
  --daily-report-interval <ms>     Discord progress-summary interval (default: 86400000 = 24h)
  --help                         Show this help

This is a CPU brute-force / lottery-odds tool: puzzle ranges above ~50 bits
are far beyond what any CPU (or realistically, any number of them) can fully
cover. Check a live tracker (e.g. privatekeys.pw/puzzles/bitcoin-puzzle-tx)
for current solved/unsolved status before investing serious time.
`;

const DAY_MS = 24 * 60 * 60 * 1000;

function parseArgs(argv) {
  const args = { addresses: [], hash160s: [], mode: 'sequential', reportIntervalMs: 5000, dailyReportMs: DAY_MS };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => argv[++i];
    switch (arg) {
      case '--help':
      case '-h':
        console.log(HELP);
        process.exit(0);
        break;
      case '--puzzle':
        args.puzzle = Number(next());
        break;
      case '--start':
        args.start = next();
        break;
      case '--end':
        args.end = next();
        break;
      case '--address':
        args.addresses.push(next());
        break;
      case '--hash160':
        args.hash160s.push(next());
        break;
      case '--mode':
        args.mode = next();
        break;
      case '--workers':
        args.workers = Number(next());
        break;
      case '--checkpoint':
        args.checkpointPath = next();
        break;
      case '--resume':
        args.resume = true;
        break;
      case '--fresh':
        args.fresh = true;
        break;
      case '--no-rotate':
        args.noRotate = true;
        break;
      case '--reshard':
        args.reshard = true;
        break;
      case '--report-interval':
        args.reportIntervalMs = Number(next());
        break;
      case '--discord-webhook':
        args.discordWebhook = next();
        break;
      case '--daily-report-interval':
        args.dailyReportMs = Number(next());
        break;
      default:
        throw new Error(`Unknown argument "${arg}". Run with --help for usage.`);
    }
  }
  if (args.mode !== 'sequential' && args.mode !== 'random') {
    throw new Error(`--mode must be "sequential" or "random", got "${args.mode}"`);
  }
  return args;
}

function resolveRangeAndLabel(args) {
  if (args.puzzle !== undefined) {
    const { start, end } = rangeForPuzzle(args.puzzle);
    return { start, end, label: `puzzle${args.puzzle}` };
  }
  if (args.start !== undefined && args.end !== undefined) {
    const start = parseHexBigInt(args.start, '--start');
    const end = parseHexBigInt(args.end, '--end');
    if (start > end) throw new Error('--start must be <= --end');
    return { start, end, label: `range_${args.start.replace(/^0x/i, '')}_${args.end.replace(/^0x/i, '')}` };
  }
  throw new Error('Provide either --puzzle <n> or both --start and --end. Run with --help for usage.');
}

function formatDuration(ms) {
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return `${h}h ${m}m ${sec}s`;
}

// Puzzle ranges are astronomically large, so a plain percentage rounds to
// "0.000000%" - fall back to scientific notation for anything that tiny.
function formatPercent(numerator, denominator) {
  if (denominator === 0n) return '0%';
  const percent = (Number(numerator) / Number(denominator)) * 100;
  return percent > 0 && percent < 0.0001 ? `${percent.toExponential(3)}%` : `${percent.toFixed(6)}%`;
}

function formatYears(years) {
  if (!Number.isFinite(years)) return 'forever';
  return years < 1000 ? years.toFixed(1) : years.toExponential(2);
}

// If --puzzle was given and no target was explicitly provided, look up that
// puzzle's known address instead of making the user pass --address too.
// An explicit --address/--hash160 always wins (the user asked for it).
function autofillPuzzleTarget(args) {
  if (args.puzzle === undefined) return;
  if (args.addresses.length > 0 || args.hash160s.length > 0) return;

  const puzzle = getPuzzle(args.puzzle);
  args.addresses.push(puzzle.address);
  console.log(`Puzzle #${args.puzzle} address (from data/puzzles.json): ${puzzle.address}`);
  if (puzzle.solved) {
    console.log(
      `Note: puzzle #${args.puzzle} shows as already solved as of when data/puzzles.json was last updated. ` +
      `There's likely no unclaimed prize here - this will just find the (already public) private key.`
    );
  }
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const { start, end, label } = resolveRangeAndLabel(args);
  autofillPuzzleTarget(args);
  const targetSet = buildTargetSet({ addresses: args.addresses, hash160s: args.hash160s });
  const targetHash160s = Array.from(targetSet);

  const checkpointPath = args.checkpointPath || checkpoint.defaultPathFor(label);

  if (args.fresh && args.reshard) {
    throw new Error('--fresh and --reshard are contradictory (--fresh discards the checkpoint --reshard would redistribute)');
  }

  // Auto-resume by default if a checkpoint is sitting there - a crash/reboot
  // shouldn't silently throw away progress just because nobody remembered to
  // pass --resume. --fresh explicitly discards it; --resume is now only
  // useful as a loud assertion ("fail if there's nothing to resume").
  const existingCheckpoint = args.fresh ? null : checkpoint.load(checkpointPath);
  if (args.resume && !existingCheckpoint) {
    throw new Error(`--resume given but no checkpoint found at ${checkpointPath}`);
  }
  if (args.reshard && !existingCheckpoint) {
    throw new Error(`--reshard given but no checkpoint found at ${checkpointPath} to reshard`);
  }
  if (args.reshard && !args.workers) {
    throw new Error('--reshard requires --workers <n> (the worker count to redistribute the remaining work into)');
  }

  let workerRanges;
  let pivot;
  if (existingCheckpoint) {
    if (existingCheckpoint.start !== start || existingCheckpoint.end !== end) {
      throw new Error(`Checkpoint at ${checkpointPath} is for a different range than requested`);
    }
    if (existingCheckpoint.mode !== undefined && existingCheckpoint.mode !== args.mode) {
      throw new Error(
        `Checkpoint at ${checkpointPath} was created with --mode ${existingCheckpoint.mode}, ` +
        `but --mode ${args.mode} was requested. Pass --fresh to discard it and start over in the new mode.`
      );
    }
    pivot = existingCheckpoint.pivot;

    if (args.reshard) {
      // Gather what's genuinely left to check (parts already fully passed
      // are dropped; the part a worker was mid-way through is truncated to
      // start from where it actually left off) and redistribute that across
      // the new worker count - no work is lost or double-counted.
      const remaining = [];
      for (const w of existingCheckpoint.workers) {
        for (const part of w.parts) {
          if (part.to < w.current) continue;
          remaining.push({ from: part.from < w.current ? w.current : part.from, to: part.to });
        }
      }
      if (remaining.length === 0) {
        workerRanges = [];
        console.log('Nothing left to reshard - the checkpoint shows this range as already fully covered.');
      } else {
        workerRanges = splitSegments(remaining, args.workers).map((parts) => ({ parts, current: parts[0].from }));
        console.log(`Resharded remaining work from ${existingCheckpoint.workers.length} to ${workerRanges.length} workers.`);
      }
    } else {
      workerRanges = existingCheckpoint.workers.map((w) => ({ parts: w.parts, current: w.current }));
      console.log(`Found existing checkpoint at ${checkpointPath} - resuming automatically (${workerRanges.length} workers).`);
      console.log('(Pass --fresh to ignore it and start over instead, or --reshard --workers <n> to redistribute onto a different worker count.)');
      if (args.workers && args.workers !== workerRanges.length) {
        console.log(`Note: --workers ${args.workers} ignored; using the ${workerRanges.length} worker chunks saved in the checkpoint. (Use --reshard to actually change this.)`);
      }
    }
  } else {
    const workerCount = args.workers || os.cpus().length;
    if (args.mode === 'random') {
      pivot = start;
      workerRanges = Array.from({ length: workerCount }, () => ({ parts: [{ from: start, to: end }], current: start }));
    } else {
      // A fresh sequential run starts at a random point and wraps around by
      // default, so it isn't scanning the exact same low end of the range
      // as everyone else's default run - order never affects coverage or
      // success odds, only decorrelation from other independent searchers.
      pivot = args.noRotate ? start : randomBigIntInRange(start, end);
      const segments = rotatedSegments(start, end, pivot);
      workerRanges = splitSegments(segments, workerCount).map((parts) => ({ parts, current: parts[0].from }));
    }
    console.log(args.fresh ? 'Starting fresh (--fresh given, ignoring any existing checkpoint).' : 'Starting fresh (no existing checkpoint found).');
    if (args.mode === 'sequential') {
      console.log(
        pivot === start
          ? 'Starting at the low end of the range (--no-rotate given).'
          : `Starting at a random point in the range (0x${pivot.toString(16)}) and wrapping around, to decorrelate from other default runs.`
      );
    }
  }

  if (workerRanges.length === 0) {
    // Only reachable via --reshard finding nothing left; nothing to spawn,
    // nothing to wait on - let main() return and the process exit naturally.
    return;
  }

  const perPuzzleWebhook = args.puzzle !== undefined ? getWebhookForPuzzle(args.puzzle) : undefined;
  let webhookUrl;
  let webhookSource;
  if (args.discordWebhook) {
    webhookUrl = args.discordWebhook;
    webhookSource = '--discord-webhook';
  } else if (perPuzzleWebhook) {
    webhookUrl = perPuzzleWebhook;
    webhookSource = `config/webhooks.json[${args.puzzle}]`;
  } else if (process.env.DISCORD_WEBHOOK_URL) {
    webhookUrl = process.env.DISCORD_WEBHOOK_URL;
    webhookSource = 'DISCORD_WEBHOOK_URL';
  }

  console.log(`Range: 0x${start.toString(16)} - 0x${end.toString(16)} (${(end - start + 1n).toString()} keys)`);
  console.log(`Mode: ${args.mode}, workers: ${workerRanges.length}, targets: ${targetHash160s.length}`);
  console.log(`Checkpoint: ${checkpointPath}`);
  console.log(`Discord alerts: ${webhookUrl ? `enabled (via ${webhookSource})` : 'disabled (set --discord-webhook, config/webhooks.json, or DISCORD_WEBHOOK_URL to enable)'}`);

  const startTime = Date.now();
  let sessionKeysChecked = 0n;
  let found = false;
  const workers = [];
  const positions = workerRanges.map((r) => r.current);
  // process.exit() aborts in-flight I/O, so every Discord alert's promise is
  // tracked here and awaited before exiting - otherwise the one alert that
  // matters most (a match) could get cut off before Discord ever receives it.
  const pendingAlerts = [];
  function alert(message) {
    if (!webhookUrl) return;
    pendingAlerts.push(sendDiscordAlert(webhookUrl, message));
  }

  function saveCheckpoint() {
    checkpoint.save(checkpointPath, {
      label,
      start,
      end,
      mode: args.mode,
      pivot,
      updatedAt: new Date().toISOString(),
      workers: workerRanges.map((r, i) => ({ parts: r.parts, current: positions[i] }))
    });
  }

  function printProgress() {
    const elapsedMs = Date.now() - startTime;
    const rate = elapsedMs > 0 ? Number(sessionKeysChecked) / (elapsedMs / 1000) : 0;
    console.log(
      `[${formatDuration(elapsedMs)}] checked ${sessionKeysChecked.toString()} keys ` +
      `(${rate.toFixed(0)} keys/sec)`
    );
  }

  // How many keys of a worker's assignment are done: parts fully behind
  // `current` count in full, the part `current` sits in counts partially,
  // parts not yet reached count as zero. Works the same whether a worker
  // has one contiguous part (the common case) or several (after a rotation
  // wrap-point or a reshard boundary landed inside its assignment).
  function keysCompletedForParts(parts, current) {
    let completed = 0n;
    for (const part of parts) {
      if (part.to < current) {
        completed += part.to - part.from + 1n;
      } else if (part.from <= current) {
        completed += current - part.from;
        break;
      } else {
        break;
      }
    }
    return completed;
  }

  // Sum of completed keys across all workers, from `positions` (live) and
  // each worker's fixed `parts` - stays accurate across restarts, resumes,
  // and reshards.
  function computeCumulativeProgress() {
    const totalRange = end - start + 1n;
    let totalChecked = 0n;
    for (let i = 0; i < workerRanges.length; i++) {
      totalChecked += keysCompletedForParts(workerRanges[i].parts, positions[i]);
    }
    return { totalChecked, totalRange };
  }

  function sendDailyReport() {
    if (found) return;
    const elapsedMs = Date.now() - startTime;
    const rate = elapsedMs > 0 ? Number(sessionKeysChecked) / (elapsedMs / 1000) : 0;

    let progressLines;
    if (args.mode === 'sequential') {
      const { totalChecked, totalRange } = computeCumulativeProgress();
      const remaining = totalRange - totalChecked;
      const yearsToFullCoverage = rate > 0 ? Number(remaining) / rate / (365.25 * 24 * 3600) : Infinity;
      progressLines =
        `Progress: ${totalChecked.toString()} / ${totalRange.toString()} keys checked (${formatPercent(totalChecked, totalRange)})\n` +
        `At this rate (~${rate.toFixed(0)} keys/sec), full coverage of the range is ~${formatYears(yearsToFullCoverage)} years away.`;
    } else {
      progressLines =
        `Checked ${sessionKeysChecked.toString()} random samples this run (~${rate.toFixed(0)} keys/sec).\n` +
        `Random mode has no fixed end point / exact resume, so there's no "% of range" to report.`;
    }

    alert(
      `Daily report - ${label} on ${os.hostname()}\n` +
      `Running for ${formatDuration(elapsedMs)}.\n` +
      `${progressLines}\n` +
      `No match yet.`
    );
  }

  function stopAll() {
    for (const w of workers) {
      try { w.postMessage({ type: 'stop' }); } catch (_) { /* worker may have already exited */ }
    }
  }

  function handleFound(msg) {
    if (found) return; // another worker may report a match before it sees the stop signal
    found = true;
    const banner = [
      '',
      '################ MATCH FOUND ################',
      `private key (decimal): ${msg.privateKeyDecimal}`,
      `private key (hex, plain):  ${msg.privateKeyHexPlain}`,
      `private key (hex, padded to 32 bytes): ${msg.privateKeyHex}`,
      `WIF (compressed):   ${msg.wifCompressed}`,
      `WIF (uncompressed): ${msg.wifUncompressed}`,
      `public key (compressed):   ${msg.publicKeyCompressedHex}`,
      `public key (uncompressed): ${msg.publicKeyUncompressedHex}`,
      `address (compressed):   ${msg.addressCompressed}`,
      `address (uncompressed): ${msg.addressUncompressed}`,
      '##############################################',
      ''
    ].join('\n');
    console.log(banner);
    fs.appendFileSync(
      path.join(process.cwd(), 'found.txt'),
      `${new Date().toISOString()}\n${banner}\n`
    );
    stopAll();
    saveCheckpoint();

    // Deliberately no private key/WIF here - that stays local in found.txt.
    // A webhook is a third party; a key controlling real BTC shouldn't
    // transit it if we can avoid it.
    alert(
      `**MATCH FOUND** on ${os.hostname()} (${label})\n` +
      `Address: ${msg.addressCompressed} / ${msg.addressUncompressed}\n` +
      `Private key details are in \`found.txt\` on that machine - go get them now.`
    );
  }

  let exited = 0;
  const reportInterval = setInterval(() => {
    printProgress();
    saveCheckpoint();
  }, args.reportIntervalMs);
  const dailyReportInterval = setInterval(sendDailyReport, args.dailyReportMs);

  alert(
    `Started searching ${label} on ${os.hostname()}: ${(end - start + 1n).toString()} keys, ` +
    `${workerRanges.length} workers, mode=${args.mode}. Daily reports every ${formatDuration(args.dailyReportMs)}.`
  );

  workerRanges.forEach((range, workerId) => {
    const worker = new Worker(path.join(__dirname, '..', 'src', 'worker.js'), {
      workerData: {
        workerId,
        parts: range.parts.map((p) => ({ from: p.from.toString(), to: p.to.toString() })),
        current: range.current.toString(),
        mode: args.mode,
        targetHash160s,
        reportIntervalMs: args.reportIntervalMs
      }
    });
    workers.push(worker);

    worker.on('message', (msg) => {
      if (msg.type === 'progress') {
        sessionKeysChecked += BigInt(msg.keysChecked);
        positions[msg.workerId] = BigInt(msg.current);
      } else if (msg.type === 'found') {
        handleFound(msg);
      }
    });

    worker.on('error', (err) => {
      console.error(`Worker ${workerId} error:`, err);
      alert(
        `Worker ${workerId} crashed on ${os.hostname()} (${label}): ${err.message}\n` +
        `The other workers keep going, but you're down a core until this is restarted.`
      );
    });

    worker.on('exit', () => {
      exited++;
      if (exited === workers.length) {
        clearInterval(reportInterval);
        clearInterval(dailyReportInterval);
        printProgress();
        if (!found) {
          saveCheckpoint();
          console.log('Range exhausted (or stopped) with no match found.');
        }
        // Wait for any in-flight Discord alerts (a match, above all) - exit()
        // aborts pending I/O, and a 10s worst case here is a fine trade for
        // not silently losing the one alert that matters most.
        Promise.allSettled(pendingAlerts).then(() => process.exit(0));
      }
    });
  });

  process.on('SIGINT', () => {
    console.log('\nInterrupted, saving checkpoint...');
    clearInterval(reportInterval);
    clearInterval(dailyReportInterval);
    saveCheckpoint();
    stopAll();
    setTimeout(() => process.exit(1), 1000);
  });
}

try {
  main();
} catch (err) {
  console.error(`Error: ${err.message}`);
  process.exit(1);
}
