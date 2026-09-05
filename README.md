# BitCrack2

A bounded-range Bitcoin private key search tool, built for working on the
[Bitcoin puzzle transaction](https://privatekeys.pw/puzzles/bitcoin-puzzle-tx)
(the "1000 BTC puzzle") rather than brute-forcing the entire keyspace against
a database of funded addresses.

Puzzle N's private key lies in `[2^(N-1), 2^N - 1]`. This tool searches a
range like that against one or more known target addresses (or raw hash160
values), using multiple worker threads across your CPU cores.

## Reality check

Puzzle #71 alone is a 2^70-key range - about 1.18 x 10^21 keys. On CPU, this
tool does roughly 25-70 microseconds per key per core (measured via the
native `secp256k1` bindings' EC point-add operation), so even a 64-core
machine covers on the order of 1-3 million keys/sec. That's
nowhere close to exhaustively covering a 2^70+ range in any human timescale.
This is a CPU lottery-odds tool: useful for learning, for verifying candidate
keys, for small/already-narrowed ranges, or for contributing a slice of a
larger coordinated/distributed effort - not a realistic solo cracker for the
higher puzzle numbers.

Check a live tracker (e.g. [privatekeys.pw/puzzles/bitcoin-puzzle-tx](https://privatekeys.pw/puzzles/bitcoin-puzzle-tx))
for which puzzles are currently solved/unsolved before investing real time -
that status changes over time and isn't hardcoded here.

## Install

Requires Node.js 16+.

```bash
npm install
```

`secp256k1` ships prebuilt native bindings (libsecp256k1) for win32-x64,
linux-x64 (glibc and musl) and darwin-arm64, so no compiler/build toolchain
is needed on Windows or on a Linux server.

## Usage

```bash
node bin/solve.js --puzzle 71 [options]
node bin/solve.js --start <hex> --end <hex> --hash160 <hex> [options]
```

Range (pick one):

- `--puzzle <n>` - search puzzle #n's range: `[2^(n-1), 2^n - 1]`, and its target address is looked up automatically from `data/puzzles.json` (see [Puzzle data](#puzzle-data) below) - no need to pass `--address` too
- `--start <hex>` / `--end <hex>` - manual range override

Target (required with `--start`/`--end`; optional with `--puzzle`, since that fills it in automatically):

- `--address <addr>` - P2PKH address to match (repeatable). Overrides the auto-filled address if used together with `--puzzle`.
- `--hash160 <hex>` - raw hash160 to match, 40 hex chars (repeatable)

Options:

- `--mode <sequential|random>` - search strategy (default: `sequential`)
- `--workers <n>` - worker threads (default: all CPU cores)
- `--checkpoint <path>` - checkpoint file (default: `./checkpoint.<puzzle-or-range>.json`)
- `--resume` - resume from the checkpoint file instead of `--start`
- `--no-rotate` - a fresh sequential run starts at a random point in the range and wraps around by default (see below); this disables that and starts at `--start` like before. No effect on `--resume` or `--mode random`.
- `--reshard` - when resuming, redistribute the checkpoint's remaining (not yet scanned) work across a new `--workers` count, instead of keeping whatever count it was saved with. Use this after moving to a machine with a different core count. Requires both an existing checkpoint and `--workers`.
- `--report-interval <ms>` - progress print / checkpoint-save interval (default: `5000`)
- `--discord-webhook <url>` - Discord webhook to notify on a match or a worker crash (or set `DISCORD_WEBHOOK_URL` instead, so the URL isn't in shell history/process listings)
- `--daily-report-interval <ms>` - Discord progress-summary interval (default: `86400000` = 24h)

**Sequential mode** (default) splits the range into one contiguous chunk per
worker and walks each chunk key-by-key using incremental EC point addition
(`pubkey + G`) instead of a full scalar multiplication per key - this is what
makes it fast enough to be worth running, and it's what makes checkpointing
and resuming exact: each worker just remembers the last key it checked.

**Random mode** has each worker repeatedly sample a random key from the full
range. No exact resume (there's nothing to resume - it's memoryless), but no
need to coordinate a range split either.

**Randomized starting point:** a fresh sequential run picks one random point
in the range, scans forward from there, and wraps back around to the start -
covering the whole range exactly once, at full incremental speed throughout.
The point of this: if you always start at the literal beginning of a puzzle's
range (the default anyone would get), you're duplicating exactly whatever
anyone else's default run - or an existing pool - has already covered. Order
never affects coverage or success odds, so a single random start is enough to
decorrelate from that without any speed cost. The chosen point is saved in
the checkpoint so a resume continues from the same rotation. Use `--no-rotate`
to start at `--start` instead (old behavior).

**Moving to a different machine / more cores:** copy both the repo and the
checkpoint file to the new machine, run `npm install` there (native bindings
are platform-specific, so `node_modules` itself won't carry over), then run
the same command - it resumes automatically. If the new machine has a
different core count than what the checkpoint was saved with, add
`--reshard --workers <n>` once to redistribute the *remaining* work across
the new count (nothing already covered gets rescanned, nothing gets skipped):

```bash
node bin/solve.js --puzzle 71 --reshard --workers 64
```

On a match, full key details are printed and appended to `found.txt`, and all
workers stop immediately.

## Example

```bash
node bin/solve.js --puzzle 71 --workers 8
```

## Puzzle data

`data/puzzles.json` has every puzzle's target address (and a `solved` flag),
sourced from [btcpuzzle.info](https://btcpuzzle.info/puzzle)'s own structured
data and cross-checked programmatically against this tool's own range formula
(every one of the 160 entries' implied range matched exactly, no duplicate or
malformed addresses). `solved` is a snapshot from whenever this file was last
regenerated - it only changes when someone actually solves a puzzle, but
don't treat it as a live guarantee. If a puzzle you want isn't in the file
(or you want to refresh solved/unsolved status), just pass `--address`
manually instead, or regenerate the file from that site's data.

## Checkpointing

Every `--report-interval`, the current position of every worker is written
to the checkpoint file. If interrupted (Ctrl+C, a crash, a reboot), a final
checkpoint is saved before exit where possible.

**Resuming is automatic.** Just run the same command again (same
`--puzzle`/`--start`/`--end`) and it picks up where it left off - it never
silently rescans a range it already covered just because you forgot a flag:

```bash
node bin/solve.js --puzzle 71
```

- `--resume` is optional; it only changes behavior by making the run fail
  loudly if no checkpoint is found at the expected path (useful if you think
  you're resuming but e.g. got the `--checkpoint` path wrong).
- `--fresh` explicitly discards any existing checkpoint and starts over from
  `--start` - the only way to throw away saved progress.

## Alerts (Discord)

This is meant to run unattended for a long time (a lottery ticket, not a
one-shot job), so it can push updates to a Discord channel via a
[webhook](https://support.discord.com/hc/en-us/articles/228383668-Intro-to-Webhooks):

**One webhook for everything (the common case):** set `DISCORD_WEBHOOK_URL`
once and every puzzle you ever run alerts to that same channel, with no
per-puzzle setup needed:

```bash
# Linux/macOS - add to your shell profile to persist across sessions:
export DISCORD_WEBHOOK_URL=https://discord.com/api/webhooks/...
# Windows PowerShell - persists across all future sessions after a restart:
setx DISCORD_WEBHOOK_URL "https://discord.com/api/webhooks/..."

node bin/solve.js --puzzle 71
node bin/solve.js --puzzle 1
```

Or pass it inline just for one run: `--discord-webhook https://discord.com/api/webhooks/...`
(fine for a one-off, but it'll end up in shell history).

**Different webhook per puzzle** (only if you actually want puzzle A and
puzzle B alerting to different channels - most people won't need this): if you're running several puzzles at once
(each in its own process) and want them alerting to different channels, copy
`config/webhooks.example.json` to `config/webhooks.json` and map puzzle
numbers to webhook URLs:

```json
{
  "1": "https://discord.com/api/webhooks/.../...",
  "71": "https://discord.com/api/webhooks/.../..."
}
```

`config/webhooks.json` is gitignored - it holds secrets (anyone with a
webhook URL can post into that channel), unlike `data/puzzles.json` which is
public reference data safe to commit. Precedence when multiple sources are
configured: `--discord-webhook` > `config/webhooks.json[<puzzle>]` (only
applies to `--puzzle` runs) > `DISCORD_WEBHOOK_URL`. The startup log line
("Discord alerts: enabled (via ...)") always shows which one won.

You get four kinds of messages:

- **Started** - once, at launch, so you immediately know the webhook is wired up correctly (rather than finding out it's broken 24 hours later).
- **Daily report** - every `--daily-report-interval` (default 24h): elapsed time, keys/sec, cumulative progress through the range (persists across `--resume`s), and - honestly - the rough number of years full coverage would take at the current rate.
- **Worker crashed** - if a worker thread dies unexpectedly, so you know you're running on fewer cores than you think.
- **MATCH FOUND** - immediately, if a target is ever hit. The Discord message deliberately does **not** include the private key/WIF - those stay local in `found.txt` only, since a webhook is a third party and a key controlling real BTC shouldn't transit it if avoidable. The alert just tells you to go check `found.txt` on that machine.

The process waits for any in-flight Discord alert to finish sending before it exits (up to ~10s) - otherwise a match found right as the process wraps up could get lost.

## Verifying it works

```bash
npm run selftest
```

Runs the crypto pipeline (privkey -> pubkey -> hash160 -> address/WIF, and
the incremental point-add path) against known values, including deriving the
known address for puzzle #1 (private key `1`).
