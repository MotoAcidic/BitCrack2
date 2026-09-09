#!/usr/bin/env node
'use strict';

const os = require('os');
const path = require('path');
const fs = require('fs');
const { Worker } = require('worker_threads');
const bs58check = require('bs58check');

const { rangeForPuzzle, parseHexBigInt, rotatedSegments, fullKeyspaceRange } = require('../src/range');
const { splitSegments } = require('../src/segments');
const { randomBigIntInRange } = require('../src/random');
const { buildTargetIndex, writeGpuAddressFile } = require('../src/target');
const checkpoint = require('../src/checkpoint');
const { sendDiscordAlert } = require('../src/alert');
const { getPuzzle, getAllPuzzles } = require('../src/puzzles');
const localConfig = require('../src/localConfig');
const distributed = require('../src/distributed');
const { listNvidiaGpus } = require('../src/gpuDetect');

// A GPU worker claims this many keys' worth of zones per BitCrack
// invocation (batched via claim_next_batch - see sql/schema.sql and
// src/gpuWorker.js), regardless of what --chunk-size the run was actually
// created with. A BitCrack process has real fixed per-invocation overhead
// (CUDA context init, starting-point generation) that dominates wall-clock
// time if the claimed range is too small - this target keeps that overhead
// a small fraction of the time actually spent scanning.
const GPU_TARGET_BATCH_KEYS = 2_000_000_000n;

const HELP = `
BitCrack2 - bounded-range Bitcoin puzzle key search

WHAT THIS IS
  The "Bitcoin puzzle transaction" is a set of 160 addresses, each funded
  with real BTC, where address N's private key is known to lie somewhere in
  the range [2^(N-1), 2^N - 1] - a bounded haystack, unlike a random address
  where the key could be literally anywhere. This tool searches that bounded
  range directly instead of brute-forcing the entire keyspace, which is what
  makes it tractable at all for the lower puzzle numbers.
  Run --list-puzzles to see every puzzle's address, solved status, and
  current reward, or --puzzle-info <n> for full detail on one of them.

HOW A SEARCH RUNS
  - CPU workers walk the range using incremental EC point-addition (add the
    generator point once per step instead of a full scalar multiplication
    per key) - see REALITY CHECK below for realistic odds.
  - GPU workers (optional) drive the real BitCrack tool as a subprocess for
    far higher throughput - see "GPU support" below.
  - Solo runs checkpoint locally and resume automatically. Configure
    Supabase (see "Distributed mode" below) to have multiple machines search
    the same puzzle together via a shared work queue instead.
  - Optional Discord webhooks post started/found/daily-progress alerts.

QUICK START
  node bin/solve.js --list-puzzles --unsolved-only     # see what's open
  node bin/solve.js --puzzle-info 71                   # full detail on one
  node bin/solve.js --puzzle 71                        # search it (all CPU cores)

Usage:
  node bin/solve.js --puzzle <n> [options]
  node bin/solve.js --start <hex> --end <hex> --hash160 <hex> [options]

Puzzle reference (exits immediately, no search runs):
  --list-puzzles                 List every puzzle: #, status, reward, address.
  --unsolved-only                 With --list-puzzles, show only unsolved ones.
  --solved-only                   With --list-puzzles, show only solved ones.
  --puzzle-info <n>               Full detail on one puzzle: address, range,
                                    status, reward, and its private key if
                                    solved (these are public once solved -
                                    this never touches your own found.txt).

Range (pick one):
  --puzzle <n>          Search puzzle #n's range: [2^(n-1), 2^n - 1]
                          Its target address is looked up automatically from
                          data/puzzles.json - no need to pass --address too.
  --start <hex>         Range start, hex (with --end)
  --end <hex>           Range end, hex (with --start)
  (neither, with --mode random)  Defaults to the entire valid keyspace - a
                          target address reveals nothing about where its
                          private key sits, so a random search against your
                          own list has no meaningful range to derive; see
                          REALITY CHECK below before expecting this to work.

Target (required with --start/--end; optional with --puzzle, which fills
this in automatically unless you override it). Supports P2PKH ("1...") and
native SegWit/bech32 ("bc1q...") addresses - not P2SH ("3...", its hash160
is of a script, not a pubkey, so it's never reachable this way) or taproot
("bc1p...", no single-pubkey hash160 at all):
  --address <addr>      Address to match (repeatable) - for a short,
                          deliberately-typed list. An unsupported address
                          type throws immediately, since a typo here should
                          be obvious right away, not silently ignored.
  --hash160 <hex>       Raw hash160 to match, 40 hex chars (repeatable)
  --address-file <path> A bulk address list, one per line (or "address,
                          balance" - only the first token per line is used).
                          Lenient, unlike --address: unsupported/blank lines
                          are just skipped and counted, since most lines in
                          a large third-party list (e.g. a funded-addresses
                          dump like addresses.loyce.club) will legitimately
                          be a type this tool can't search for. Works with
                          --gpu-device too (see GPU support below), though
                          BitCrack's GPU search only ever matches legacy
                          P2PKH ("1...") addresses from it - bech32/P2SH/
                          taproot entries are usable on CPU only.

Options:
  --mode <sequential|random>   Search strategy (default: sequential). Random picks
                                    a private key at random per attempt instead of
                                    walking the range in order - runs standalone on
                                    this one machine even with Supabase configured
                                    (see "Distributed mode" below), and isn't usable
                                    with --gpu-device.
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
  --discord-webhook <url>          Discord "log" webhook: started, daily reports, and worker
                                    crashes - not every zone claimed (distributed mode),
                                    which would run into Discord's rate limit over a
                                    long-running search.
                                    One webhook for everything you run, not per-puzzle.
                                    Precedence: this flag > config/local.json > DISCORD_WEBHOOK_URL.
  --discord-solved-webhook <url>   Discord webhook for MATCH FOUND only - keep the rare,
                                    important event out of the high-volume log channel.
                                    Precedence: this flag > config/local.json >
                                    DISCORD_SOLVED_WEBHOOK_URL > falls back to the log
                                    webhook if nothing else is set.
  --daily-report-interval <ms>     Discord progress-summary interval (default: 36000000 = 10h;
                                    the flag name is legacy - it isn't literally daily)
  --help                         Show this help

config/local.json holds every machine-specific secret (Supabase, both
Discord webhooks) in one place - see config/local.example.json for the
shape. Copy it there and fill in your own; it's gitignored, so cloning or
handing this project to someone else never carries your secrets with it -
missing config just means that feature stays off, not a crash.

Distributed mode (multiple machines on the same puzzle):
  Configure Supabase (config/local.json, or SUPABASE_URL/SUPABASE_KEY env
  vars - the service_role/secret key, see sql/schema.sql) to coordinate with
  other machines via a shared Postgres work queue instead of a local
  checkpoint file. --mode random always runs standalone on this one machine
  instead, even with Supabase configured - a shared run's whole purpose is
  dividing a range into fixed zones to claim, which random sampling has
  nothing like to coordinate.
  --resume/--fresh/--reshard/--no-rotate/--checkpoint don't apply (the DB is
  the single source of truth for progress, shared by every machine pointed
  at it). Every machine just runs the same command - whichever gets there
  first creates the run, everyone else joins it automatically. Zones are
  claimed in random order (not sequential) - doesn't change your odds, but
  decorrelates from any other pool/tool also scanning this puzzle by default
  from the low end.
  --chunk-size <n>                Keys per claimed zone, decimal (default: 5000000,
                                    sized for CPU throughput - leave it alone even
                                    for a GPU-only run; GPU workers claim a BATCH
                                    of many zones per BitCrack invocation instead
                                    of needing a bigger zone size - see GPU support
                                    below). Fixed forever per-run at creation time.
  --lease-seconds <n>              Seconds before an unfinished zone's claim
                                    expires and becomes reclaimable by anyone
                                    (crash recovery) (default: 600)
  --worker-id <name>               Identifies this machine in claimed_by/
                                    solved_by (default: <hostname>-<pid>)
  --payout-address <address>       Your own BTC address, recorded against this
                                    --worker-id so the run owner knows where to
                                    send a reward if your machine is the one
                                    that finds a match. Optional, just a label
                                    (not verified as belonging to you) - not
                                    sensitive, so it's fine that this reaches
                                    Supabase and (if found) the solved-webhook
                                    alert. This is separate from and never
                                    touches the actual private key, which stays
                                    local in found.txt no matter what.
                                    Every distributed worker checks in with
                                    Supabase's "contributors" table on startup
                                    regardless of whether this flag is set - it's
                                    what lets the run owner see who's working on
                                    what (query it directly in the Supabase SQL
                                    editor - see sql/schema.sql's comments next
                                    to check_in_contributor for the query).
                                    --payout-address just also fills in where to
                                    pay, when you choose to give it.

GPU support (via BitCrack, https://github.com/brichard19/BitCrack):
  BitCrack itself isn't bundled - build it yourself (Visual Studio + the
  CUDA Toolkit, targeting your GPU's compute capability) and point this
  tool at the built cuBitCrack.exe. GPU workers only run in distributed
  mode (they need a shared Supabase run to claim zones from) and only
  search real address text - --address and/or --address-file both work
  (one or many addresses; BitCrack's own -i file support is used under the
  hood), but not a raw --hash160, since there's no address text to give it.
  Only legacy P2PKH ("1...") addresses are ever matched on GPU - BitCrack's
  binary itself doesn't recognize bech32/P2SH/taproot address text, so
  those are filtered out before the search starts (a startup line reports
  how many targets were usable vs. skipped).
  --list-gpus                     List detected NVIDIA GPUs (id, name) and exit.
                                    Needs only the NVIDIA driver, not CUDA/BitCrack.
  --gpu-device <id>                Use this GPU for the search (repeatable for
                                    multiple GPUs). Each adds one more worker
                                    alongside whatever --workers CPU threads run.
  --bitcrack-path <path>           Path to your built cuBitCrack.exe. Falls back
                                    to config/local.json's "bitcrackPath", the
                                    BITCRACK_PATH env var, or a binary bundled
                                    into this build from vendor/bitcrack/ (see
                                    vendor/bitcrack/README.md), in that order.
  --run-id <name>                  Join/create a distributed run under this name
                                    instead of the default (puzzle<N>, or
                                    range_<start>_<end>). GPU workers always join
                                    the SAME run as CPU workers on the same
                                    puzzle/range - never a separate one - claiming
                                    a batch of many zones per BitCrack invocation
                                    (so a zone finishing in milliseconds and
                                    burning most of the GPU's time on claim/spawn
                                    overhead isn't a problem) instead of needing
                                    its own bigger chunk size. This is what makes
                                    it impossible for a CPU worker and a GPU
                                    worker on the same run to ever be handed
                                    overlapping keys - they draw from the exact
                                    same claims table.

REALITY CHECK
  This is a lottery-odds tool: puzzle ranges above ~50 bits are far beyond
  what any CPU (or realistically, any number of them) can fully cover even
  with a GPU's help. --list-puzzles / --puzzle-info reflect this file's own
  last-refreshed snapshot (see "node scripts/generate-puzzles.js" in the
  README to refresh it) - not a live guarantee, so double check a puzzle's
  actual current status before investing serious time into it.
`;

const DAILY_REPORT_MS = 10 * 60 * 60 * 1000; // 10h, not literally daily - kept the flag name for compatibility

function parseArgs(argv) {
  const args = {
    addresses: [],
    hash160s: [],
    mode: 'sequential',
    reportIntervalMs: 5000,
    dailyReportMs: DAILY_REPORT_MS,
    chunkSize: 5_000_000n,
    leaseSeconds: 600,
    gpuDeviceIds: []
  };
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
      case '--discord-solved-webhook':
        args.discordSolvedWebhook = next();
        break;
      case '--daily-report-interval':
        args.dailyReportMs = Number(next());
        break;
      case '--chunk-size':
        args.chunkSize = BigInt(next());
        break;
      case '--lease-seconds':
        args.leaseSeconds = Number(next());
        break;
      case '--worker-id':
        args.workerIdBase = next();
        break;
      case '--list-gpus':
        args.listGpus = true;
        break;
      case '--gpu-device':
        args.gpuDeviceIds.push(Number(next()));
        break;
      case '--bitcrack-path':
        args.bitcrackPath = next();
        break;
      case '--run-id':
        args.runId = next();
        break;
      case '--list-puzzles':
        args.listPuzzles = true;
        break;
      case '--unsolved-only':
        args.unsolvedOnly = true;
        break;
      case '--solved-only':
        args.solvedOnly = true;
        break;
      case '--puzzle-info':
        args.puzzleInfo = Number(next());
        break;
      case '--payout-address':
        args.payoutAddress = next();
        break;
      case '--address-file':
        args.addressFile = next();
        break;
      default:
        throw new Error(`Unknown argument "${arg}". Run with --help for usage.`);
    }
  }
  if (args.mode !== 'sequential' && args.mode !== 'random') {
    throw new Error(`--mode must be "sequential" or "random", got "${args.mode}"`);
  }
  if (args.payoutAddress !== undefined && !looksLikeBitcoinAddress(args.payoutAddress)) {
    throw new Error(`--payout-address "${args.payoutAddress}" doesn't look like a valid Bitcoin address.`);
  }
  return args;
}

function resolveRangeAndLabel(args) {
  if (args.puzzle !== undefined) {
    const { start, end } = rangeForPuzzle(args.puzzle);
    return { start, end, label: args.runId || `puzzle${args.puzzle}` };
  }
  if (args.start !== undefined && args.end !== undefined) {
    const start = parseHexBigInt(args.start, '--start');
    const end = parseHexBigInt(args.end, '--end');
    if (start > end) throw new Error('--start must be <= --end');
    return { start, end, label: args.runId || `range_${args.start.replace(/^0x/i, '')}_${args.end.replace(/^0x/i, '')}` };
  }
  // Random/lottery mode has no bounded range to derive from a target list
  // (an address reveals nothing about where its private key sits in the
  // keyspace) - so with no explicit --puzzle/--start/--end, default to
  // scanning the entire valid keyspace rather than requiring the caller to
  // spell out secp256k1's group order by hand.
  if (args.mode === 'random') {
    const { start, end } = fullKeyspaceRange();
    return { start, end, label: args.runId || 'full-keyspace-random' };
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

// Always a plain decimal percentage - never exponential notation - with at
// least 7 digits after the decimal point. Puzzle ranges are astronomically
// large, so a plain fixed 7 places would often round tiny-but-real progress
// away to "0.0000000%" (indistinguishable from literally zero); when that
// would happen, this extends further to the right until the first
// significant digit actually shows.
function formatPercent(numerator, denominator) {
  if (denominator === 0n || numerator <= 0n) return (0).toFixed(7) + '%';
  const percent = (Number(numerator) / Number(denominator)) * 100;
  const leadingZeros = Math.max(0, -Math.floor(Math.log10(percent)) - 1);
  const decimals = Math.max(7, leadingZeros + 4);
  return `${percent.toFixed(decimals)}%`;
}

function formatYears(years) {
  if (!Number.isFinite(years)) return 'forever';
  return years < 1000 ? years.toFixed(1) : years.toExponential(2);
}

// Comma-separated, exact, no precision loss even for astronomically large
// BigInts (unlike converting through Number first) - toLocaleString works
// directly on BigInt.
function commas(n) {
  return n.toLocaleString('en-US');
}

// Same job as formatYears, but for something meant to be read at a glance
// in a Discord message rather than a terminal: "6.79e+8 years" forces the
// reader to do their own exponent math, where "~679.0 million years" (or,
// past any scale word a general audience would recognize, a comparison to
// the age of the universe) doesn't.
const YEAR_SCALE_WORDS = [[1e12, 'trillion'], [1e9, 'billion'], [1e6, 'million'], [1e3, 'thousand']];
const UNIVERSE_AGE_YEARS = 13.8e9;
function formatHumanYears(years) {
  if (!Number.isFinite(years)) return 'forever';
  if (years < 1) return `${(years * 365).toFixed(1)} days`;
  if (years < 1000) return `${years.toFixed(1)} years`;
  if (years >= UNIVERSE_AGE_YEARS * 1000) {
    return `unfathomably long (~${(years / UNIVERSE_AGE_YEARS).toExponential(1)}x the age of the universe)`;
  }
  for (const [threshold, word] of YEAR_SCALE_WORDS) {
    if (years >= threshold) return `~${(years / threshold).toFixed(1)} ${word} years`;
  }
  return `${Math.round(years).toLocaleString('en-US')} years`;
}

// Puzzle ranges reach 2^256 - far past Number precision - so express a huge
// BigInt count as "digits" + a scientific-notation approximation rather than
// converting straight to Number (which would just be Infinity or lose
// precision silently).
function formatKeyCount(n) {
  const digits = n.toString();
  if (digits.length <= 15) return digits;
  const mantissa = `${digits[0]}.${digits.slice(1, 4)}`;
  return `~${mantissa}e${digits.length - 1}`;
}

// Loose format check only (not a full checksum/network validation for every
// address type) - just enough to catch an obvious typo/paste error before
// it gets recorded as "pay the reward here". Accepts P2PKH/P2SH (base58check,
// version 0x00 or 0x05) and the general shape of a bech32/bech32m address
// (bc1...) without verifying its checksum.
function looksLikeBitcoinAddress(address) {
  if (/^bc1[a-z0-9]{25,90}$/i.test(address)) return true;
  try {
    const version = bs58check.decode(address)[0];
    return version === 0x00 || version === 0x05;
  } catch (_) {
    return false;
  }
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
      `There's likely no unclaimed prize here - this will just find the (already public) private key` +
      (puzzle.privateKeyHex ? ` (already known: 0x${puzzle.privateKeyHex}).` : '.')
    );
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));

  if (args.listGpus) {
    const gpus = await listNvidiaGpus();
    if (gpus.length === 0) {
      console.log('No NVIDIA GPUs detected (or the NVIDIA driver / nvidia-smi isn\'t installed).');
    } else {
      for (const gpu of gpus) console.log(`${gpu.id}: ${gpu.name}`);
    }
    return;
  }

  if (args.unsolvedOnly && args.solvedOnly) {
    throw new Error('--unsolved-only and --solved-only are mutually exclusive.');
  }

  if (args.listPuzzles) {
    let puzzles = getAllPuzzles();
    if (args.unsolvedOnly) puzzles = puzzles.filter((p) => !p.solved);
    if (args.solvedOnly) puzzles = puzzles.filter((p) => p.solved);
    for (const p of puzzles) {
      const status = p.solved ? 'SOLVED  ' : 'UNSOLVED';
      const reward = p.reward ? `${p.reward} BTC`.padEnd(14) : ''.padEnd(14);
      console.log(`#${String(p.id).padStart(3)}  ${status}  ${reward} ${p.address}`);
    }
    const all = getAllPuzzles();
    console.log(`\n${puzzles.length} shown of ${all.length} total - ${all.filter((p) => !p.solved).length} unsolved, ${all.filter((p) => p.solved).length} solved.`);
    console.log('Run --puzzle-info <n> for full detail on one puzzle.');
    return;
  }

  if (args.puzzleInfo !== undefined) {
    const p = getPuzzle(args.puzzleInfo);
    const { start, end } = rangeForPuzzle(p.id);
    console.log(`Puzzle #${p.id}`);
    console.log(`  Address:      ${p.address}`);
    console.log(`  Status:       ${p.solved ? 'Solved' : 'Unsolved'}`);
    let rewardLine;
    if (p.reward) rewardLine = `${p.reward} BTC (real on-chain balance)`;
    else if (p.solved) rewardLine = 'already claimed (0 BTC remaining - the private key is public)';
    else rewardLine = 'no funds currently detected at this address (per this snapshot)';
    console.log(`  Reward:       ${rewardLine}`);
    console.log(`  Range (hex):  0x${start.toString(16)} - 0x${end.toString(16)}`);
    console.log(`  Range size:   2^${p.id - 1} keys (${formatKeyCount(end - start + 1n)})`);
    console.log(`  Private key:  ${p.solved ? (p.privateKeyHex ? `0x${p.privateKeyHex} (decimal ${BigInt('0x' + p.privateKeyHex).toString()})` : 'known publicly, but not recorded in data/puzzles.json') : 'not yet known'}`);
    return;
  }

  const { start, end, label } = resolveRangeAndLabel(args);
  autofillPuzzleTarget(args);
  if (args.addressFile && !fs.existsSync(args.addressFile)) {
    throw new Error(`--address-file "${args.addressFile}" doesn't exist.`);
  }
  if (args.addressFile) {
    // Reading/validating is fast (one streaming pass), but sorting a truly
    // huge list (tens of millions of entries) is genuinely slow - measured
    // ~10 minutes for 45 million on real hardware - and prints nothing
    // while it happens, which would otherwise look exactly like a hang.
    // Only a first-time cost per file, though - see target.js's cache.
    console.log(`Reading and indexing ${args.addressFile} - a very large list can take several minutes the first time (cached afterward)...`);
  }
  const { index: targetIndex, skipped: addressFileSkipped, fromCache } = await buildTargetIndex({
    addresses: args.addresses,
    hash160s: args.hash160s,
    addressFile: args.addressFile
  });
  if (args.addressFile) {
    console.log(
      `Loaded targets from ${args.addressFile}: ${targetIndex.count} unique target(s) total` +
      (fromCache ? ' (from cache)' : addressFileSkipped > 0 ? ` (${addressFileSkipped} line(s) skipped - blank, or an unsupported address type like P2SH/taproot)` : '')
    );
  }
  if (targetIndex.count === 0) {
    throw new Error('No target address, hash160, or --address-file provided.');
  }

  const supabaseConfig = localConfig.resolveSupabase();
  let distributedConfig = supabaseConfig ? { url: supabaseConfig.url, key: supabaseConfig.key } : null;

  if (distributedConfig && args.mode === 'random') {
    // A shared run's whole purpose is dividing a range into fixed chunks to
    // claim/complete - random sampling has no such coverage to coordinate
    // (every worker, anywhere, just keeps guessing forever), so there's
    // nothing distributed mode would add here. Falls back to the same
    // solo/local path a plain non-Supabase run already uses, rather than
    // refusing to run at all.
    console.log('Note: --mode random runs standalone on this machine (a shared/distributed run has no fixed chunks to coordinate for random sampling).');
    distributedConfig = null;
  }

  if (distributedConfig) {
    const conflicting = ['resume', 'fresh', 'reshard', 'noRotate', 'checkpointPath']
      .filter((k) => args[k]);
    if (conflicting.length > 0) {
      throw new Error(
        `--${conflicting[0].replace(/[A-Z]/g, (c) => '-' + c.toLowerCase())} doesn't apply in distributed mode - ` +
        `the shared database is the single source of truth for progress, not a local checkpoint file.`
      );
    }
  }

  let bitcrackPath;
  let gpuTargetsFile;
  let gpuBatchZones;
  if (args.gpuDeviceIds.length > 0) {
    if (!distributedConfig) {
      throw new Error('--gpu-device requires distributed mode (Supabase configured) - GPU workers claim zones from the shared run, they don\'t do a standalone local search.');
    }
    bitcrackPath = args.bitcrackPath || localConfig.resolveBitcrackPath();
    if (!bitcrackPath) {
      throw new Error('--gpu-device given but no BitCrack path set - pass --bitcrack-path, set it in config/local.json, set BITCRACK_PATH, or drop a build into vendor/bitcrack/ before packaging the GUI.');
    }
    if (!fs.existsSync(bitcrackPath)) {
      throw new Error(`--bitcrack-path "${bitcrackPath}" doesn't exist. Build BitCrack first (see --help).`);
    }
    // BitCrack's own GPU binary reads targets as address text via -i FILE
    // (one per line, and it tolerates/reports bad lines itself) - so a
    // loaded --address-file or several --address values now work on GPU
    // too, not just a single manual --address. It only ever recognizes
    // legacy P2PKH ("1...") address text though, so bech32/P2SH/taproot
    // entries (fine for CPU, which matches on hash160 directly) and raw
    // --hash160 values (no address text to give it) are filtered out here.
    gpuTargetsFile = path.join(os.tmpdir(), `bitcrack2-gpu-targets-${label}-${process.pid}.txt`);
    const { written: gpuTargetCount, skipped: gpuTargetsSkipped } = await writeGpuAddressFile(
      { addresses: args.addresses, addressFile: args.addressFile },
      gpuTargetsFile
    );
    if (gpuTargetCount === 0) {
      throw new Error('--gpu-device found no usable target address - BitCrack\'s GPU search only supports legacy P2PKH ("1...") addresses, not bech32/P2SH/taproot addresses or raw --hash160 values. Provide at least one --address or --address-file entry of that type.');
    }
    console.log(
      `GPU targets: ${gpuTargetCount} legacy P2PKH address(es) usable by BitCrack` +
      (gpuTargetsSkipped > 0 ? ` (${gpuTargetsSkipped} skipped - bech32/P2SH/taproot/hash160, which BitCrack's GPU search can't use)` : '')
    );
  }

  // A random-mode run against the same --puzzle/--start/--end as a
  // sequential one shares the exact same `label` (e.g. "puzzle74") but is
  // an entirely different, unrelated search - sequential distributed
  // (Supabase, no local checkpoint) can legitimately run at the same time
  // as a standalone random search of the same puzzle (see the
  // distributedConfig-drop above). Without this suffix, both would resolve
  // to the identical local checkpoint filename and immediately collide the
  // first time either fell back to a local checkpoint - exactly what
  // happened running `--puzzle 74 --mode random` right after a `--puzzle
  // 74` sequential checkpoint already existed on disk.
  const checkpointLabel = args.mode === 'random' ? `${label}-random` : label;
  const checkpointPath = args.checkpointPath || checkpoint.defaultPathFor(checkpointLabel);
  const workerIdBase = args.workerIdBase || `${os.hostname()}-${process.pid}`;

  let workerRanges;
  let pivot;

  if (distributedConfig) {
    // Capped, not the full list - target_hash160s is purely informational
    // (nothing in the schema reads it back for actual coordination logic;
    // zone claiming only cares about the key range), and a real bulk
    // --address-file list can be tens of millions of entries - far too
    // many to usefully store in a database column.
    await distributed.ensureRun(distributedConfig, {
      id: label,
      start,
      end,
      chunkSize: args.chunkSize,
      targetHash160s: targetIndex.toHexArray(20)
    });
    const workerCount = args.workers !== undefined ? args.workers : os.cpus().length;
    workerRanges = Array.from({ length: workerCount }, () => ({ distributed: true }));
    console.log(`Joined distributed run "${label}" (creating it if it didn't already exist).`);

    // Always check in - even without a payout address, this is what lets
    // the run owner see every worker_id that's ever actually worked on a
    // run (not just ones who happened to also provide an address).
    try {
      await distributed.checkInContributor(distributedConfig, workerIdBase, label, args.payoutAddress);
      console.log(
        `Checked in as worker "${workerIdBase}" on "${label}"` +
        (args.payoutAddress ? ` (payout address on file: ${args.payoutAddress})` : '')
      );
    } catch (err) {
      console.error(`Failed to check in with Supabase: ${err.message}`);
    }

    if (args.gpuDeviceIds.length > 0) {
      // ensure_run's `on conflict (id) do nothing` means the chunk_size
      // this process passed above may not be what actually got stored - if
      // the run already existed (created by an earlier CPU or GPU worker),
      // its original chunk_size is what's authoritative forever. GPU batch
      // size has to be computed from the REAL stored value, not just
      // trusted from args.chunkSize, or a GPU worker could end up claiming
      // a wildly different amount of work than intended.
      const run = await distributed.getRun(distributedConfig, label);
      const actualChunkSize = BigInt(run.chunk_size);
      // BigInt division truncates toward zero, so a chunk_size bigger than
      // the whole target already yields 0n here - the `|| 1` covers that
      // (and only that) case, claiming a single zone per batch instead.
      gpuBatchZones = Number(GPU_TARGET_BATCH_KEYS / actualChunkSize) || 1;
      console.log(
        `GPU workers will claim ${gpuBatchZones} zone(s) at a time (${actualChunkSize} keys each, ~${(gpuBatchZones * actualChunkSize).toLocaleString()} keys/batch) ` +
        `from the same "${label}" run CPU workers use here - not a separate run, so neither side can rescan the other's completed zones.`
      );
    }
  } else {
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
      const workerCount = args.workers !== undefined ? args.workers : os.cpus().length;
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
  }

  if (workerRanges.length === 0 && args.gpuDeviceIds.length === 0) {
    // No CPU workers (e.g. --reshard found nothing left, or a deliberate
    // --workers 0 GPU-only run with no GPUs actually given either) and no
    // GPU workers - nothing to spawn, nothing to wait on, let main() return
    // and the process exit naturally.
    return;
  }

  let webhookUrl;
  let webhookSource;
  if (args.discordWebhook) {
    webhookUrl = args.discordWebhook;
    webhookSource = '--discord-webhook';
  } else {
    const resolved = localConfig.resolveLogWebhook();
    if (resolved) {
      webhookUrl = resolved.url;
      webhookSource = resolved.source;
    }
  }

  // A separate, low-volume channel for the one event that actually matters -
  // falls back to the log webhook above if nothing dedicated is configured.
  let solvedWebhookUrl;
  let solvedWebhookSource;
  if (args.discordSolvedWebhook) {
    solvedWebhookUrl = args.discordSolvedWebhook;
    solvedWebhookSource = '--discord-solved-webhook';
  } else {
    const resolved = localConfig.resolveSolvedWebhook();
    if (resolved) {
      solvedWebhookUrl = resolved.url;
      solvedWebhookSource = resolved.source;
    } else {
      solvedWebhookUrl = webhookUrl;
      solvedWebhookSource = webhookSource && `${webhookSource} (log webhook - no dedicated solved webhook set)`;
    }
  }

  console.log(`Range: 0x${start.toString(16)} - 0x${end.toString(16)} (${(end - start + 1n).toString()} keys)`);
  console.log(`Mode: ${args.mode}, CPU workers: ${workerRanges.length}, GPU workers: ${args.gpuDeviceIds.length}, targets: ${targetIndex.count}`);
  console.log(distributedConfig ? `Coordination: distributed (Supabase run "${label}", worker id "${workerIdBase}", config via ${supabaseConfig.source})` : `Checkpoint: ${checkpointPath}`);
  console.log(`Discord log alerts: ${webhookUrl ? `enabled (via ${webhookSource})` : 'disabled (set --discord-webhook, config/local.json, or DISCORD_WEBHOOK_URL to enable)'}`);
  console.log(`Discord solved alerts: ${solvedWebhookUrl ? `enabled (via ${solvedWebhookSource})` : 'disabled'}`);

  const startTime = Date.now();
  let sessionKeysChecked = 0n;
  let found = false;
  let distributedErrorAlerted = false;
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
  function alertSolved(message) {
    if (!solvedWebhookUrl) return;
    pendingAlerts.push(sendDiscordAlert(solvedWebhookUrl, message));
  }

  function saveCheckpoint() {
    if (distributedConfig) return; // the shared DB is the source of truth instead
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

  async function sendDailyReport() {
    if (found) return;
    const elapsedMs = Date.now() - startTime;
    const rate = elapsedMs > 0 ? Number(sessionKeysChecked) / (elapsedMs / 1000) : 0;

    // A fenced code block keeps the actual numbers monospaced/aligned in
    // Discord (markdown-rendered like everything else in the message) so
    // they read as a small stats table instead of a run-on sentence full
    // of raw digit strings - that, plus comma-formatting every big number
    // and spelling out the ETA in scale words (formatHumanYears) rather
    // than raw scientific notation, is what actually makes this readable
    // at a glance instead of requiring the reader to do their own math.
    let statsBlock;
    if (distributedConfig) {
      // Shared cross-machine progress, not just this process's session stats.
      // Zone selection is random rather than a monotonic cursor, so this is
      // a live aggregate over the claims table rather than a single number.
      try {
        const run = await distributed.getRun(distributedConfig, label);
        if (run.solved) return; // someone else found it since our last check; the exit path will report it
        const totalRange = end - start + 1n;
        const progress = await distributed.getProgress(distributedConfig, label);
        const remaining = totalRange - progress.keysClaimed;
        const yearsToFullCoverage = rate > 0 ? Number(remaining) / rate / (365.25 * 24 * 3600) : Infinity;
        statsBlock =
          `Keys scanned:  ${commas(progress.keysClaimed)}\n` +
          `Total in range: ${commas(totalRange)}\n` +
          `Percent done:  ${formatPercent(progress.keysClaimed, totalRange)}\n` +
          `Zones:         ${commas(progress.zonesClaimed)} claimed, ${commas(progress.zonesDone)} fully done\n\n` +
          `This machine's rate: ~${commas(Math.round(rate))} keys/sec\n` +
          `ETA at that rate alone: ${formatHumanYears(yearsToFullCoverage)}\n` +
          `(other machines searching this run make the real ETA shorter)`;
      } catch (err) {
        statsBlock = `(Couldn't fetch shared progress: ${err.message})`;
      }
    } else if (args.mode === 'sequential') {
      const { totalChecked, totalRange } = computeCumulativeProgress();
      const remaining = totalRange - totalChecked;
      const yearsToFullCoverage = rate > 0 ? Number(remaining) / rate / (365.25 * 24 * 3600) : Infinity;
      statsBlock =
        `Keys checked:  ${commas(totalChecked)}\n` +
        `Total in range: ${commas(totalRange)}\n` +
        `Percent done:  ${formatPercent(totalChecked, totalRange)}\n\n` +
        `Rate:          ~${commas(Math.round(rate))} keys/sec\n` +
        `ETA:           ${formatHumanYears(yearsToFullCoverage)}`;
    } else {
      statsBlock =
        `Random samples checked this run: ${commas(sessionKeysChecked)}\n` +
        `Rate:          ~${commas(Math.round(rate))} keys/sec\n\n` +
        `(random mode has no fixed end point, so there's no "% of range" to report)`;
    }

    alert(
      `📊 **Progress report — ${label}** (host: ${os.hostname()})\n` +
      `Running for **${formatDuration(elapsedMs)}** — no match yet.\n` +
      '```\n' + statsBlock + '\n```'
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
      ...(args.payoutAddress ? [`payout address on file: ${args.payoutAddress}`] : []),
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

    if (distributedConfig) {
      // So every other machine's next claim call sees this immediately and
      // stops - tracked in pendingAlerts too so exit() waits for it to land.
      pendingAlerts.push(
        distributed.markSolved(distributedConfig, label, workerIdBase).catch((err) => {
          console.error(`Failed to mark run solved in Supabase: ${err.message}`);
        })
      );
    }

    // Deliberately no private key/WIF here - that stays local in found.txt.
    // A webhook is a third party; a key controlling real BTC shouldn't
    // transit it if we can avoid it. Public key isn't sensitive - it's
    // public by definition - so that's fine to include.
    const solvedWhat = args.puzzle !== undefined ? `Puzzle #${args.puzzle}` : `Range ${label}`;
    alertSolved(
      `**${solvedWhat} SOLVED**\n` +
      `Machine: ${os.hostname()}\n` +
      `Address: ${msg.addressCompressed} / ${msg.addressUncompressed}\n` +
      `Public key (compressed): ${msg.publicKeyCompressedHex}\n` +
      `Public key (uncompressed): ${msg.publicKeyUncompressedHex}\n` +
      (args.payoutAddress ? `Pay out to: ${args.payoutAddress}\n` : '') +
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
    `${workerRanges.length} CPU + ${args.gpuDeviceIds.length} GPU workers, mode=${args.mode}. ` +
    `Progress reports every ${formatDuration(args.dailyReportMs)}.`
  );

  function attachWorkerHandlers(worker, workerId) {
    workers.push(worker);

    worker.on('message', (msg) => {
      if (msg.type === 'progress') {
        sessionKeysChecked += BigInt(msg.keysChecked);
        positions[msg.workerId] = BigInt(msg.current);
      } else if (msg.type === 'found') {
        handleFound(msg);
      } else if (msg.type === 'distributed-error') {
        // Always visible locally - a Supabase call failing repeatedly (a
        // schema bug, bad credentials, network issue) must never fail
        // silently, or every worker just retries forever with zero signal
        // anything is wrong (this is exactly how a real bug hid earlier).
        console.error(`Worker ${msg.workerId}: ${msg.message}`);
        if (!distributedErrorAlerted) {
          distributedErrorAlerted = true;
          alert(`Distributed coordination error on ${os.hostname()} (${label}): ${msg.message}\nWorkers will keep retrying, but check this if it persists.`);
        }
      }
    });

    worker.on('error', (err) => {
      console.error(`Worker ${workerId} error:`, err);
      alert(
        `Worker ${workerId} crashed on ${os.hostname()} (${label}): ${err.message}\n` +
        `The other workers keep going, but you're down a core (or GPU) until this is restarted.`
      );
    });

    worker.on('exit', async () => {
      exited++;
      if (exited === workers.length) {
        clearInterval(reportInterval);
        clearInterval(dailyReportInterval);
        printProgress();
        if (!found) {
          saveCheckpoint();
          if (distributedConfig) {
            try {
              const run = await distributed.getRun(distributedConfig, label);
              console.log(
                run && run.solved
                  ? `Solved by another machine (${run.solved_by}) - stopping. Nothing to find here.`
                  : 'This machine has run out of claimable work (fully claimed by everyone, or none left) with no match found.'
              );
            } catch (err) {
              console.log(`Stopped with no match found (couldn't confirm final status: ${err.message}).`);
            }
          } else {
            console.log('Range exhausted (or stopped) with no match found.');
          }
        }
        if (gpuTargetsFile) {
          try { fs.unlinkSync(gpuTargetsFile); } catch (_) { /* already gone, or never created - fine */ }
        }
        // Wait for any in-flight Discord alerts (a match, above all) - exit()
        // aborts pending I/O, and a 10s worst case here is a fine trade for
        // not silently losing the one alert that matters most.
        Promise.allSettled(pendingAlerts).then(() => process.exit(0));
      }
    });
  }

  // Built once, shared by reference (via SharedArrayBuffer) across every
  // CPU worker below - not cloned per worker, which matters once a target
  // list runs into the tens of millions of entries (see targetIndex.js).
  const targetIndexShareable = targetIndex.toShareable();
  workerRanges.forEach((range, workerId) => {
    const workerData = distributedConfig
      ? {
          workerId,
          isDistributed: true,
          supabaseUrl: distributedConfig.url,
          supabaseKey: distributedConfig.key,
          runId: label,
          workerIdString: `${workerIdBase}-${workerId}`,
          leaseSeconds: args.leaseSeconds,
          targetIndexShareable,
          reportIntervalMs: args.reportIntervalMs
        }
      : {
          workerId,
          isDistributed: false,
          parts: range.parts.map((p) => ({ from: p.from.toString(), to: p.to.toString() })),
          current: range.current.toString(),
          mode: args.mode,
          targetIndexShareable,
          reportIntervalMs: args.reportIntervalMs
        };
    const worker = new Worker(path.join(__dirname, '..', 'src', 'worker.js'), { workerData });
    attachWorkerHandlers(worker, workerId);
  });

  // One worker per selected GPU, numbered after the CPU workers so IDs in
  // logs/alerts are unambiguous. Joins the exact same run/claims table as
  // the CPU workers above (same `label`, same chunk_size) - not a separate
  // run - claiming a batch of gpuBatchZones zones at a time so a GPU
  // worker and a CPU worker on this puzzle can never be handed overlapping
  // keys. See src/gpuWorker.js.
  args.gpuDeviceIds.forEach((gpuDeviceId, i) => {
    const workerId = workerRanges.length + i;
    const worker = new Worker(path.join(__dirname, '..', 'src', 'worker.js'), {
      workerData: {
        workerId,
        isDistributed: true,
        isGpu: true,
        supabaseUrl: distributedConfig.url,
        supabaseKey: distributedConfig.key,
        runId: label,
        workerIdString: `${workerIdBase}-gpu${gpuDeviceId}`,
        leaseSeconds: args.leaseSeconds,
        batchZones: gpuBatchZones,
        reportIntervalMs: args.reportIntervalMs,
        bitcrackPath,
        gpuDeviceId,
        targetsFile: gpuTargetsFile,
        workDir: process.cwd()
      }
    });
    attachWorkerHandlers(worker, workerId);
  });

  function gracefulShutdown() {
    console.log(distributedConfig ? '\nInterrupted - releasing this machine (in-progress claims stay leased until they expire).' : '\nInterrupted, saving checkpoint...');
    clearInterval(reportInterval);
    clearInterval(dailyReportInterval);
    saveCheckpoint();
    stopAll();
    setTimeout(() => process.exit(1), 1000);
  }

  process.on('SIGINT', gracefulShutdown);
  // SIGTERM is what systemd (and most other process managers - Docker,
  // pm2, etc.) actually sends on stop/restart, not SIGINT - without this,
  // a `systemctl stop`/restart would get no response until SIGKILL, losing
  // the chance to save a clean local checkpoint (matters most outside
  // distributed mode, where the local checkpoint is the only record of
  // progress rather than Supabase).
  process.on('SIGTERM', gracefulShutdown);

  // A GUI parent process can't reliably send a real SIGINT to a child on
  // Windows, so it can ask for the same clean shutdown by writing "STOP" to
  // this process's stdin instead - works identically cross-platform, and is
  // harmless for normal interactive/terminal use (Ctrl+C's SIGINT delivery
  // is unaffected by whether anything is also reading stdin).
  let stdinBuffer = '';
  process.stdin.on('data', (chunk) => {
    stdinBuffer += chunk.toString();
    if (stdinBuffer.includes('STOP')) gracefulShutdown();
  });
}

main().catch((err) => {
  console.error(`Error: ${err.message}`);
  process.exit(1);
});
