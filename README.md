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
- Neither, with `--mode random` (see below) - defaults to the entire valid keyspace. There's no way to derive a meaningful range from a target address/list on its own (an address reveals nothing about where its private key sits - that's what keeps the cryptography secure), so a random/lottery search against your own list has nothing to bound it to except "everywhere."

Target (required with `--start`/`--end`; optional with `--puzzle`, since that fills it in automatically):

- `--address <addr>` - P2PKH ("1...") or native SegWit/bech32 ("bc1q...") address to match (repeatable). Overrides the auto-filled address if used together with `--puzzle`. Not P2SH ("3...") or taproot ("bc1p...") - see `--address-file` below for why.
- `--hash160 <hex>` - raw hash160 to match, 40 hex chars (repeatable)
- `--address-file <path>` - a bulk address list, one per line (or `address,balance` - only the first token per line is used), for checking your own custom target list instead of/alongside a puzzle - e.g. a funded-addresses dump from [addresses.loyce.club](https://addresses.loyce.club/). Unlike `--address`, this is lenient: blank lines and unsupported address types are just skipped and counted rather than failing the whole load, since most lines in a large third-party list will legitimately be a type this tool can't search for (P2SH's hash160 is of a script, not a pubkey, so it's unreachable by this tool's pubkey-based search regardless of key; taproot has no single-pubkey hash160 at all). Works with `--gpu-device` too - BitCrack's own `-i FILE` support is used under the hood, so a loaded file or several `--address` values both work on GPU now, not just a single address. GPU search only ever matches legacy P2PKH ("1...") address text though (BitCrack's binary doesn't recognize bech32/P2SH/taproot text at all), so anything else in the list is silently unsearchable on GPU - a startup log line reports how many targets ended up usable vs. skipped for that reason. The GUI's "Custom List" mode has a file picker for this that never loads the file's content into the app itself, just its path - safe for very large lists.

  The file is streamed line-by-line and matched against a flat, sorted, memory-bounded index rather than a plain in-memory `Set` - a real dump of tens of millions of addresses (the loyce.club ones can be 1GB+) would otherwise exceed a JS `Set`'s hard maximum size and crash. The first run against a given file parses and sorts every entry, which for a multi-million-line list can take several minutes (a console message says so at startup) - a `<file>.bitcrack2-index-cache` file is written alongside it afterward, so any later run against the same file (e.g. trying it against several puzzles in a row) loads instantly instead of re-parsing. The cache is automatically rebuilt if the source file's contents change (detected via its modification time); it's only used when `--address-file` is the sole target source (not combined with `--address`/`--hash160`).

Options:

- `--mode <sequential|random>` - search strategy (default: `sequential`)
- `--workers <n>` - worker threads (default: all CPU cores)
- `--checkpoint <path>` - checkpoint file (default: `./checkpoint.<puzzle-or-range>.json`)
- `--resume` - resume from the checkpoint file instead of `--start`
- `--no-rotate` - a fresh sequential run starts at a random point in the range and wraps around by default (see below); this disables that and starts at `--start` like before. No effect on `--resume` or `--mode random`.
- `--reshard` - when resuming, redistribute the checkpoint's remaining (not yet scanned) work across a new `--workers` count, instead of keeping whatever count it was saved with. Use this after moving to a machine with a different core count. Requires both an existing checkpoint and `--workers`.
- `--report-interval <ms>` - progress print / checkpoint-save interval (default: `5000`)
- `--discord-webhook <url>` - Discord webhook to notify on a match or a worker crash (or set `DISCORD_WEBHOOK_URL` instead, so the URL isn't in shell history/process listings)
- `--daily-report-interval <ms>` - Discord progress-summary interval (default: `36000000` = 10h; the flag name is legacy, it isn't literally daily)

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

## Distributed mode (multiple machines on the same puzzle)

Everything above coordinates threads on *one* machine. To have several
machines actively search the *same* puzzle at once without duplicating each
other's work, back it with a shared Postgres database (built for/tested
against [Supabase](https://supabase.com)'s free tier) instead of a local
checkpoint file:

1. Create a Supabase project, open its SQL editor, and run [sql/schema.sql](sql/schema.sql) once (safe to re-run - it's all `if not exists`/`or replace`).
2. Get the project URL and the **service_role/secret** key (Project Settings → API - the "secret" one, not "publishable"/"anon". Treat it like a password: it bypasses row-level security, so keep it in `config/local.json` or an env var, never commit it or paste it into a public channel).
3. Put both in `config/local.json` (see [Configuration](#configuration) below), or set `SUPABASE_URL`/`SUPABASE_KEY` env vars, and run the tool exactly as before - no extra flags needed:

```json
{
  "supabase": {
    "url": "https://your-project.supabase.co",
    "key": "sb_secret_..."
  }
}
```

```bash
node bin/solve.js --puzzle 71
```

Every machine you point at the same project with the same `--puzzle`/range
just runs this same command. Whichever gets there first creates the run in
the database; every other machine (and every other process on the same
machine) joins it automatically and only ever gets handed keys nobody else
has claimed.

**How coordination works:** puzzle ranges are far too large to pre-create a
database row per zone (puzzle #71 alone would need ~10^13-10^14 rows at a
CPU-appropriate chunk size). Instead a zone is addressed purely by its index
(computed from `start_key`/`--chunk-size`, never stored per-zone), and a
machine claims a `--chunk-size`-sized zone by picking a **random** not-yet-
claimed index and atomically inserting a claim row for it (a unique
constraint turns "is this already claimed" into a normal insert-collision,
retried with another random index - collision odds are negligible for
puzzle-sized ranges, since only a tiny fraction of the zone space is ever
actually touched). Zone order doesn't change your odds - exhaustive coverage
finds the key in the same expected time regardless of order - but it does
decorrelate from any other pool/tool also searching this puzzle that
defaults to scanning sequentially from the low end, same as ours would
otherwise. Each claim carries a `--lease-seconds` lease; if a machine
crashes or gets killed mid-zone, another machine automatically reclaims that
exact zone once the lease expires (verified live: an abandoned zone is
picked up again before any new territory, never skipped) - no heartbeat
process needed if zones are sized to finish comfortably inside the lease
window. When any machine finds the match, it flips a `solved` flag that
every other machine checks before claiming its next zone, so they all stop
within about one zone's worth of time.

**The private key never touches the database** - only ever a `solved` flag
and which machine found it. Same principle as the Discord alert: a key
controlling real BTC shouldn't transit a third party if it can be avoided.
The actual key stays local in `found.txt` on whichever machine found it.

This replaces the local checkpoint file entirely for a given run (the shared
DB *is* the checkpoint) - `--resume`, `--fresh`, `--reshard`, `--no-rotate`
and `--checkpoint` don't apply and error if combined with distributed mode.
`--mode random` runs standalone on that one machine even with Supabase
configured, falling back to a local checkpoint instead - a shared run's whole
purpose is dividing a range into fixed zones to claim, and random sampling
has nothing like that to coordinate (every worker, anywhere, just keeps
guessing forever). Extra flags:

- `--chunk-size <n>` - keys per zone, decimal (default `5000000`, sized for CPU throughput - leave it alone even for a GPU-only run, see below)
- `--lease-seconds <n>` - seconds before an unfinished zone's claim expires and becomes reclaimable (default `600`)
- `--worker-id <name>` - identifies this machine in the database (default `<hostname>-<pid>`)
- `--run-id <name>` - join/create a run under this name instead of the default (`puzzle<N>` or `range_<start>_<end>`). GPU workers always join the exact same run as CPU workers on the same puzzle/range - **never** a separate one - and claim a *batch* of many zones per BitCrack invocation instead of needing their own bigger chunk size (`claim_next_batch` in [sql/schema.sql](sql/schema.sql); see "GPU support" below for the mechanics). This is what makes it impossible for a CPU worker and a GPU worker on the same run to ever be handed overlapping keys - they draw from the exact same claims table, whatever chunk size it was created with. (An earlier version of this tool gave GPU workers their own separate run with a much bigger chunk size instead - efficient, but meant CPU and GPU pools had zero visibility into each other's completed work and could genuinely rescan the same keys. If you're upgrading from that version, be aware that any work already done under an old `<run>-gpu` run stays exactly where it is - it doesn't retroactively merge with the main run - but everything scanned going forward is coordinated correctly.)
- `--payout-address <address>` - your own BTC address, so the run owner knows where to send a reward if your machine finds the match. Optional and unverified (just a label) - not sensitive, so it reaches Supabase and (if found) the solved-webhook alert same as everything else here. Never touches the actual private key, which always stays local in `found.txt`.

**Who's working on what:** every distributed worker (CPU or GPU) checks in with a `contributors` table on startup, regardless of whether `--payout-address` was given - that's what makes a worker_id you don't recognize (e.g. in `solved_by`) something you can actually look up instead of a dead end. As the owner, query it directly in the Supabase SQL editor (needs your secret/service_role key - see the comments next to `check_in_contributor` in [sql/schema.sql](sql/schema.sql)):

```sql
select worker_id, current_run_id, payout_address, last_seen_at from contributors order by last_seen_at desc;
```

## GPU support (via BitCrack)

CPU search alone is a lottery-odds tool (see [Reality check](#reality-check)
above); a GPU is dramatically faster. GPU workers wrap the real
[BitCrack](https://github.com/brichard19/BitCrack) CUDA/OpenCL tool as a
subprocess and only run in distributed mode, joining the **exact same run**
CPU workers on the same puzzle/range use - not a separate one - by claiming
a batch of many small zones per BitCrack invocation instead of needing a
bigger zone size of their own. That's what guarantees a CPU worker and a
GPU worker can never be handed overlapping keys: they draw from the same
claims table regardless of which one is faster.

```bash
node bin/solve.js --puzzle 71 --gpu-device 0 --bitcrack-path "C:\path\to\cuBitCrack.exe"
node bin/solve.js --list-gpus   # list detected NVIDIA GPUs (needs only the driver)
```

- `--gpu-device <id>` - repeatable, one worker per device
- `--bitcrack-path <path>` - falls back to `config/local.json`'s `bitcrackPath`, `BITCRACK_PATH`, or a bundled build (see below)
- `--workers 0` if you want GPU-only, no CPU threads

**You have to build BitCrack yourself** - it's a separate GPL project with
its own Visual Studio + CUDA Toolkit build step, and isn't redistributed as
source here. Once built, point `--bitcrack-path` at the resulting
`cuBitCrack.exe`.

## Distributing a zero-prerequisite .exe to other people

The whole point of the GUI build (see below) is that someone you hand the
`.exe` to needs **nothing pre-installed** - no Node.js, no Supabase account,
no Discord setup, and (for GPU mode) no CUDA Toolkit or manual configuration.
Everything machine-specific is either baked into the build or auto-detected
at runtime:

| What | How it reaches the recipient |
| --- | --- |
| Node runtime | Electron's own bundled binary - never installed separately |
| Native crypto bindings | Unpacked from the asar archive at build time |
| Supabase project (distributed coordination) | Baked in via `scripts/bake-config.js`, using the **publishable** key only (see [Configuration](#configuration)) |
| Discord webhooks | Baked in the same way |
| CPU core count | Recipient picks it in the GUI (defaults to cores-1) |
| GPU + BitCrack | Auto-detected (see below) - only needs an NVIDIA GPU + driver |

To make GPU mode work with **zero setup on the recipient's end**, drop your
own BitCrack build into `vendor/bitcrack/` (see
[vendor/bitcrack/README.md](vendor/bitcrack/README.md)) before running
`npm run gui:build` - the binary (and any DLLs it needs, e.g. a dynamically
linked `cudart64_*.dll`) gets bundled straight into the packaged app's
resources. The GUI then auto-fills the BitCrack path and just shows a GPU
checkbox; nobody has to build or locate anything. If `vendor/bitcrack/` is
empty, the app still works fine - it just falls back to CPU-only, and the
GPU picker only appears for someone who points `--bitcrack-path` at their
own build.

**Before you hand out a build, double check:**

1. `config/local.json` has your **publishable** Supabase key (`sb_publishable_...`), never the secret/service_role one - the secret key must never leave your own machine (see [Distributed mode](#distributed-mode-multiple-machines-on-the-same-puzzle)).
2. `sql/schema.sql` has been run once against your Supabase project, with RLS enabled and no policies (deny-all for everyone but the `SECURITY DEFINER` functions) - this is what makes the publishable key safe to bake into something you give to strangers.
3. Run `npm run gui:build` fresh (it re-runs `scripts/bake-config.js` first) so the baked config reflects your current `config/local.json`.
4. Actually launch the built `.exe` once yourself before distributing it - confirm the GPU picker (if you bundled BitCrack) and a short CPU run both work.

Recipients running the exe never see or can extract your secret key, your
webhook URLs, or the private key of anything they help find - it's written
only to their own local `found.txt`, and the Discord "MATCH FOUND" alert
deliberately omits it (see [Alerts](#alerts-discord)).

## Standalone Linux CLI build (and running it as a daemon)

The GUI is Windows-only by design (see the exe distribution section above),
but the CLI has its own zero-prerequisite build for Linux - a single
executable with no Node.js needed at runtime, same idea as the Windows exe.
The actual packaging must run on Linux itself (a real machine, or WSL2 on
Windows), since the native secp256k1 addon is platform-specific and needs
`node_modules` actually installed on this OS to pick up the right prebuild -
but if you're on Windows with WSL2 installed, you don't need to leave
PowerShell for that:

```powershell
npm run cli:build:linux
```

This transparently runs the build inside your default WSL distro (`wsl -d
Ubuntu --cd %cd% -- bash ./scripts/build-linux.sh` under the hood) and drops
the result back at `dist-linux/bitcrack2`, right alongside `dist/` from
`gui:build`. Already inside a Linux shell (a real server, or a WSL terminal
you opened yourself)? Run the same underlying script directly instead:

```bash
./scripts/build-linux.sh
```

Either way it re-runs `scripts/bake-config.js` first (same as the GUI
build), so your Supabase/Discord config from `config/local.json` ends up
baked into the binary the same way - a recipient needs nothing configured.
Verified end-to-end on Ubuntu 24.04 (WSL2), including through the exact
`npm run cli:build:linux` PowerShell path above: a real search finds a known
key correctly through the packaged binary, `SIGTERM` triggers the same
clean checkpoint-save/exit as Ctrl+C (see below - matters for systemd), and
`--list-gpus` detects a real NVIDIA GPU passed through from Windows.

Result: `dist-linux/bitcrack2` - copy it anywhere and run it:

```bash
./dist-linux/bitcrack2 --list-puzzles --unsolved-only
./dist-linux/bitcrack2 --puzzle 71
```

**To run it unattended as a background service** instead of a one-off
command - auto-starts on boot, auto-restarts on crash, logs through
`journalctl` - install it as a systemd daemon:

```bash
sudo systemd/install.sh ./dist-linux/bitcrack2
```

This creates its own unprivileged system user (`bitcrack2`, no login, no
home directory), installs the binary to `/opt/bitcrack2/`, and writes
`/etc/bitcrack2/bitcrack2.env` for you to edit (which puzzle, how many
workers - see the comments in that file, copied from
[systemd/bitcrack2.env.example](systemd/bitcrack2.env.example)). Then:

```bash
sudo systemctl start bitcrack2
journalctl -u bitcrack2 -f
```

`found.txt`/checkpoints live in `/var/lib/bitcrack2`, owned by that
dedicated user. `sudo systemd/uninstall.sh` removes the service (add
`--purge` to also delete your data/config). The unit file
([systemd/bitcrack2.service](systemd/bitcrack2.service)) explicitly handles
`SIGTERM` the same as `SIGINT`/Ctrl+C - `systemctl stop`/restart triggers
the same graceful checkpoint save as an interactive Ctrl+C would, not an
abrupt kill.

## Example

```bash
node bin/solve.js --puzzle 71 --workers 8
```

## Puzzle data

`data/puzzles.json` has every puzzle's target address, `solved` flag, BTC
`reward`, and (once solved) its `privateKeyHex` - regenerate it any time with:

```bash
node scripts/generate-puzzles.js
```

Browse it from the CLI without starting a search:

```bash
node bin/solve.js --list-puzzles                    # every puzzle: #, status, reward, address
node bin/solve.js --list-puzzles --unsolved-only     # or --solved-only
node bin/solve.js --puzzle-info 71                   # full detail on one: range, reward, private key if solved
```

The GUI has the same information as a searchable, filterable sidebar.

Sourced from [btcpuzzle.info](https://btcpuzzle.info/puzzle)'s own embedded
page data, from two different fields on that one page that turned out to
disagree in practice: address/solved/private-key come from its per-puzzle
list, but `reward` is computed from its separate real on-chain balance
lookup instead of that same list's own "reward" field - the latter is
unreliable (several currently-unsolved puzzles show a $0 reward there even
though real BTC sits at the address, almost certainly a site-side display
gap rather than reality; the on-chain balance doesn't have this problem).
Every entry is cross-checked against this tool's own range formula before
being written - the script refuses to write anything if even one address's
implied range doesn't match exactly, rather than silently writing a wrong
entry. This is a snapshot from whenever the file was last regenerated - it
only changes when someone actually solves a puzzle or a balance moves, but
don't treat it as a live guarantee. If a puzzle you want isn't in the file,
just pass `--address` manually instead.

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
one-shot job), so it can push updates to Discord via
[webhooks](https://support.discord.com/hc/en-us/articles/228383668-Intro-to-Webhooks) -
**two** of them, deliberately kept separate:

- **Log webhook** - started, daily reports, worker crashes.
- **Solved webhook** - MATCH FOUND only. Kept separate on purpose so the one event that actually matters never gets lost in the log channel's volume, and never risks Discord rate-limiting it out.

Configure both in [config/local.json](config/local.example.json) (copy the example file, gitignored, one place for every secret this tool uses - see [Configuration](#configuration) below):

```json
{
  "discordWebhooks": {
    "log": "https://discord.com/api/webhooks/.../...",
    "solved": "https://discord.com/api/webhooks/.../..."
  }
}
```

Or via env vars (`DISCORD_WEBHOOK_URL`, `DISCORD_SOLVED_WEBHOOK_URL`), or inline per-run (`--discord-webhook`, `--discord-solved-webhook` - fine for a one-off, but ends up in shell history). Precedence for each: CLI flag > `config/local.json` > env var. If no solved webhook is configured, MATCH FOUND falls back to the log webhook rather than going nowhere. The startup log lines ("Discord log alerts: enabled (via ...)" / "Discord solved alerts: enabled (via ...)") always show which source won.

One webhook pair covers every puzzle/range you ever run - there's no per-puzzle webhook mapping.

You get four kinds of log-webhook messages, plus the one solved-webhook message:

- **Started** - once, at launch, so you immediately know the webhook is wired up correctly (rather than finding out it's broken hours later) - includes the worker count, so there's no need for a separate per-worker message (which, at high worker counts, would burst past Discord's rate limit right at startup - not a hypothetical, this is exactly what an earlier version of this did).
- **Progress report** - every `--daily-report-interval` (default `36000000` = 10h; the flag name is legacy, it isn't literally daily): elapsed time, keys/sec, cumulative progress through the range (shared cross-machine progress in distributed mode), and the estimated time to full coverage at the current rate. Formatted as a small monospace stats block (comma-separated exact numbers, plus the ETA spelled out in scale words like "~678.7 million years" instead of raw scientific notation) so it's readable at a glance in Discord rather than a wall of run-on digits.
- **Worker crashed** - if a worker thread dies unexpectedly, so you know you're running on fewer cores than you think.
- **MATCH FOUND** (solved webhook) - immediately, if a target is ever hit, clearly naming which puzzle/range was solved. The Discord message deliberately does **not** include the private key/WIF - those stay local in `found.txt` only, since a webhook is a third party and a key controlling real BTC shouldn't transit it if avoidable. The alert just tells you to go check `found.txt` on that machine.

The process waits for any in-flight Discord alert to finish sending before it exits (up to ~10s) - otherwise a match found right as the process wraps up could get lost.

## Configuration

Every machine-specific secret (Supabase, both Discord webhooks) lives in one
place: `config/local.json`. Copy [config/local.example.json](config/local.example.json)
to `config/local.json` and fill in what you use - every field is optional,
and a missing file or field just means that feature stays off, never a
crash. This is gitignored, which is what makes moving machines and sharing
this project both simple:

- **Moving to a new machine** (e.g. the eventual 64-core Linux server): copy the repo *and* `config/local.json` over, `npm install` fresh there (native bindings are platform-specific), done - one file instead of hunting down several env vars.
- **Handing this project to someone else**: a `git clone` (or a zip, a fork, whatever) never carries your secrets with it, since the file is gitignored. They copy the example file to their own `config/local.json` and fill in their own Supabase project and webhooks. If they don't configure anything, the tool just runs standalone with no alerts and a local checkpoint file - no crash, no confusion.

Env vars (`SUPABASE_URL`/`SUPABASE_KEY`, `DISCORD_WEBHOOK_URL`, `DISCORD_SOLVED_WEBHOOK_URL`) still work too, for anyone who prefers that - `config/local.json` takes precedence over them if both are set, and an explicit CLI flag (where one exists) always wins over both.

## Verifying it works

```bash
npm run selftest
```

Runs the crypto pipeline (privkey -> pubkey -> hash160 -> address/WIF, and
the incremental point-add path) against known values, including deriving the
known address for puzzle #1 (private key `1`).
