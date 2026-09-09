-- BitCrack2 distributed coordination schema.
--
-- Run this once in the Supabase SQL editor for a new project (or re-run
-- after an update - it's all `if not exists`/`or replace`, safe to paste
-- over). Creates a claim-based work queue for coordinating multiple
-- machines searching the same puzzle range without duplicating work.
--
-- Design note: puzzle ranges are far too large to pre-create one row per
-- zone (puzzle #71 alone would need ~10^13-10^14 rows at a CPU-appropriate
-- chunk size). Instead, a zone is addressed purely by its index (computed
-- from start_key/chunk_size, never stored per-zone) and `claims` only ever
-- holds rows for zones that have actually been claimed - bounded by how
-- much work has really happened, not by the theoretical size of the range.
--
-- Zone selection is RANDOM, not sequential: claiming picks a random
-- not-yet-claimed zone index rather than always the next one in order.
-- This makes zero difference to the odds of finding the key (exhaustive
-- coverage has the same expected time-to-find in any order) - the real
-- reason is decorrelating from any external, uncoordinated pool/tool also
-- searching the same puzzle, which likely defaults to scanning sequentially
-- from the low end same as we would otherwise.
--
-- Security note: RLS is enabled on both tables with NO policies, so the
-- anon/publishable key - the one meant to be baked into a distributed .exe
-- handed to other people - has ZERO direct table access. All access goes
-- through the functions below, which are SECURITY DEFINER (run with the
-- privileges of whoever created them, bypassing RLS, regardless of which
-- key called them) - this exposes exactly the operations this app needs
-- (claim a zone, mark one done, report progress, mark solved) and nothing
-- else. The owner's own secret/service_role key still has full access as
-- normal (service_role always bypasses RLS) and is never baked into
-- anything distributed - keep it in config/local.json or an env var only.
-- The private key of a found puzzle is never written here; only a solved
-- flag and which machine found it.
--
-- claim_next_chunk/complete_chunk (single zone) and claim_next_batch/
-- complete_chunk_batch (up to N zones, contiguous when possible) both stay
-- defined - the current codebase (bin/solve.js) always uses the batch
-- versions now (CPU workers just request a batch of 1), but the single-zone
-- versions are kept so an already-deployed older build of this tool
-- doesn't break against an updated database. Both draw from the exact same
-- claims table/zone-index space per run, so CPU and GPU workers - and old
-- and new builds - can never be handed overlapping keys on the same run,
-- regardless of which pair of functions each one happens to call.

create table if not exists puzzle_runs (
  id text primary key,                    -- e.g. 'puzzle71' or 'range_<start>_<end>'
  start_key text not null,                -- decimal BigInt string
  end_key text not null,                  -- decimal BigInt string
  chunk_size text not null,               -- keys per zone, decimal BigInt string
  target_hash160s text[] not null,
  solved boolean not null default false,
  solved_by text,
  solved_at timestamptz,
  created_at timestamptz not null default now()
);

-- No longer used by new rows, but dropped defensively in case this is
-- re-run against a project created before random zone selection existed.
alter table puzzle_runs drop column if exists next_cursor;

create table if not exists claims (
  id bigserial primary key,
  run_id text not null references puzzle_runs(id) on delete cascade,
  from_key text not null,
  to_key text not null,
  claimed_by text not null,
  claimed_at timestamptz not null default now(),
  lease_expires_at timestamptz not null,
  status text not null default 'active' check (status in ('active', 'done', 'abandoned'))
);

-- `create table if not exists` above is a no-op against an already-existing
-- table from before random zone selection - it does NOT add new columns to
-- it. This adds zone_index explicitly for that case (and is a no-op of its
-- own on a brand-new table that already has it from the create above).
-- Only safe to backfill NOT NULL/unique here because this project's claims
-- table was verified empty before this migration; if you're adapting this
-- schema for a project with real claims rows already in it, backfill
-- zone_index for existing rows before adding these constraints.
--
-- numeric, not bigint: a puzzle's total zone count (range size / chunk
-- size) can vastly exceed bigint's ~9.2*10^18 ceiling - puzzle #111 alone
-- has ~2.6*10^26 zones at the default chunk size. Confirmed live: bigint
-- here throws "bigint out of range" on every claim attempt for any
-- sufficiently large puzzle (roughly #86+ at the default chunk size),
-- silently starving every worker in a claim/sleep/retry loop.
alter table claims add column if not exists zone_index numeric;
alter table claims alter column zone_index type numeric using zone_index::numeric;
alter table claims alter column zone_index set not null;
do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'claims_run_id_zone_index_key'
  ) then
    alter table claims add constraint claims_run_id_zone_index_key unique (run_id, zone_index);
  end if;
end;
$$;

create index if not exists claims_run_status_idx on claims (run_id, status);

-- Lock down direct table access - RLS with no policies denies everyone
-- except the table owner/superuser (which is what the SECURITY DEFINER
-- functions below run as, so they're unaffected). Doesn't restrict the
-- secret/service_role key at all - that always bypasses RLS by design.
alter table puzzle_runs enable row level security;
alter table claims enable row level security;

-- Creates a run if it doesn't already exist (does nothing if it does) - so
-- the first machine/key to start a given puzzle/range "creates" the run
-- and everyone else just joins it. Replaces a direct REST insert against
-- puzzle_runs, which no longer works for the publishable key now that RLS
-- is on with no policies.
create or replace function ensure_run(
  p_id text, p_start_key text, p_end_key text, p_chunk_size text, p_target_hash160s text[]
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into puzzle_runs (id, start_key, end_key, chunk_size, target_hash160s)
  values (p_id, p_start_key, p_end_key, p_chunk_size, p_target_hash160s)
  on conflict (id) do nothing;
end;
$$;

-- Replaces a direct REST select against puzzle_runs, same reasoning as
-- ensure_run above.
create or replace function get_run(p_id text)
returns table(
  id text, start_key text, end_key text, chunk_size text,
  target_hash160s text[], solved boolean, solved_by text, solved_at timestamptz
)
language sql
security definer
set search_path = public
as $$
  select id, start_key, end_key, chunk_size, target_hash160s, solved, solved_by, solved_at
  from puzzle_runs where id = p_id;
$$;

-- Atomically hands out a zone for a run: first tries to reclaim an expired
-- lease (crash recovery, oldest first), otherwise picks a RANDOM
-- not-yet-claimed zone index. Returns zero rows if the run is solved or
-- (for small/test ranges only - never happens for real puzzle-sized
-- ranges) no zone is left to claim.
--
-- Random selection works by picking a random candidate index and trying to
-- insert a claim row for it - the unique(run_id, zone_index) constraint
-- turns "is this zone already claimed" into a normal insert-collision
-- rather than needing to track/scan remaining indices. For puzzle-sized
-- ranges the collision probability per attempt is negligible (only a tiny
-- fraction of the zone space is ever actually touched), so this succeeds
-- on the first try in practice. The generate_series fallback after enough
-- collisions is only reachable when a run's zone space is nearly fully
-- claimed, which is only realistic for small/test ranges - and is exactly
-- when a targeted "find literally any unclaimed index" query is cheap.
create or replace function claim_next_chunk(p_run_id text, p_worker_id text, p_lease_seconds int)
returns table(claim_id bigint, from_key text, to_key text)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_run puzzle_runs%rowtype;
  v_claim_id bigint;
  v_from numeric;
  v_to numeric;
  v_chunk_size numeric;
  v_end numeric;
  v_total_zones numeric;
  v_zone_index numeric;
  v_attempt int;
begin
  -- Lock and check `solved` FIRST, before even considering reclaiming an
  -- expired lease - otherwise a solved run could still hand out an old
  -- expired-lease zone to a worker that hasn't heard the run is done yet.
  select * into v_run from puzzle_runs where id = p_run_id for update;
  if not found or v_run.solved then
    return;
  end if;

  select c.id into v_claim_id
  from claims c
  where c.run_id = p_run_id
    and c.status = 'active'
    and c.lease_expires_at < now()
  order by c.claimed_at
  limit 1
  for update skip locked;

  if v_claim_id is not null then
    update claims
    set claimed_by = p_worker_id,
        claimed_at = now(),
        lease_expires_at = now() + (p_lease_seconds || ' seconds')::interval
    where id = v_claim_id
    returning claims.from_key, claims.to_key into v_from, v_to;

    return query select v_claim_id, v_from::text, v_to::text;
    return;
  end if;

  v_chunk_size := v_run.chunk_size::numeric;
  v_end := v_run.end_key::numeric;
  v_total_zones := ceil((v_end - v_run.start_key::numeric + 1) / v_chunk_size);

  for v_attempt in 1..20 loop
    v_zone_index := floor(random() * v_total_zones);
    v_from := v_run.start_key::numeric + v_zone_index * v_chunk_size;
    v_to := least(v_from + v_chunk_size - 1, v_end);

    begin
      insert into claims (run_id, zone_index, from_key, to_key, claimed_by, lease_expires_at)
      values (p_run_id, v_zone_index, v_from::text, v_to::text, p_worker_id, now() + (p_lease_seconds || ' seconds')::interval)
      returning id into v_claim_id;
      return query select v_claim_id, v_from::text, v_to::text;
      return;
    exception when unique_violation then
      -- already claimed - try another random index
    end;
  end loop;

  -- Random probing didn't find a free zone in 20 tries - only realistic
  -- when the zone space is nearly exhausted (small/test ranges), which
  -- implies v_total_zones itself fits comfortably in a bigint (reaching
  -- this point for a puzzle-sized zone count would require an already
  -- astronomical number of claims - not realistic). Guard it explicitly
  -- anyway so this path can never overflow the way the random-probe loop
  -- above used to before it was switched to numeric.
  if v_total_zones > 9000000000000000000 then
    return; -- can't safely enumerate; effectively unreachable in practice
  end if;

  select gs.idx into v_zone_index
  from generate_series(0, (v_total_zones - 1)::bigint) as gs(idx)
  where not exists (select 1 from claims c where c.run_id = p_run_id and c.zone_index = gs.idx)
  limit 1;

  if v_zone_index is null then
    return; -- truly nothing left
  end if;

  v_from := v_run.start_key::numeric + v_zone_index * v_chunk_size;
  v_to := least(v_from + v_chunk_size - 1, v_end);

  insert into claims (run_id, zone_index, from_key, to_key, claimed_by, lease_expires_at)
  values (p_run_id, v_zone_index, v_from::text, v_to::text, p_worker_id, now() + (p_lease_seconds || ' seconds')::interval)
  returning id into v_claim_id;

  return query select v_claim_id, v_from::text, v_to::text;
end;
$$;

-- Marks a claim fully scanned (no match). Scoped to claimed_by so a claim
-- reclaimed by someone else after this caller's lease expired can't be
-- double-completed by the original (now-late) caller.
create or replace function complete_chunk(p_claim_id bigint, p_worker_id text)
returns void
language sql
security definer
set search_path = public
as $$
  update claims set status = 'done'
  where id = p_claim_id and claimed_by = p_worker_id and status = 'active';
$$;

-- GPU-oriented version of claim_next_chunk: hands out up to p_batch_zones
-- zones from the SAME zone-index space (same run_id, same claims table,
-- same chunk_size) instead of a single one - lets a GPU worker get one big
-- contiguous range per BitCrack invocation (worth doing since a BitCrack
-- process has real fixed per-invocation overhead - CUDA context init,
-- starting-point generation - that dominates wall-clock time if the
-- claimed range is too small) while still claiming from literally the same
-- table a CPU worker on the same run does. This is what makes CPU and GPU
-- workers on one run mutually exclusive by construction (the
-- unique(run_id, zone_index) constraint), instead of the earlier approach
-- of giving GPU workers their own separate run with a much bigger
-- chunk_size - that made each GPU zone efficient to scan, but meant CPU and
-- GPU pools had zero visibility into each other's completed work and could
-- genuinely rescan the same keys. See bin/solve.js/src/gpuWorker.js.
--
-- Reclaim priority is identical to claim_next_chunk and deliberately stays
-- single-zone even here (returns just one row when it applies) - crash
-- recovery doesn't need batching, and keeping it single-zone keeps the
-- redo cost cheap after a crash, same as it always has been.
--
-- The fresh-claim path first tries a contiguous block: pick a random start
-- and insert p_batch_zones consecutive zone_index rows as ONE statement -
-- a multi-row INSERT is atomic as a whole in Postgres, so any single
-- collision anywhere in the block rolls back the entire attempt rather
-- than leaving a partial block claimed, and it's retried with a new random
-- start. If that fails 20 times in a row - unrealistic for any real
-- puzzle-sized range, only reachable when a small/test range's zone space
-- is nearly fully claimed - falls back to claiming whatever individual
-- free zones it can find one at a time, up to p_batch_zones of them
-- (possibly fewer, possibly non-contiguous). Callers must not assume the
-- returned rows form one contiguous span - see gpuWorker.js's
-- groupContiguousRanges, which sorts and groups them before deciding how
-- many BitCrack invocations to run.
create or replace function claim_next_batch(p_run_id text, p_worker_id text, p_lease_seconds int, p_batch_zones int)
returns table(claim_id bigint, from_key text, to_key text)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_run puzzle_runs%rowtype;
  v_reclaim_id bigint;
  v_from numeric;
  v_to numeric;
  v_chunk_size numeric;
  v_end numeric;
  v_total_zones numeric;
  v_start numeric;
  v_batch int;
  v_attempt int;
  v_zone_index numeric;
begin
  select * into v_run from puzzle_runs where id = p_run_id for update;
  if not found or v_run.solved then
    return;
  end if;

  select c.id into v_reclaim_id
  from claims c
  where c.run_id = p_run_id
    and c.status = 'active'
    and c.lease_expires_at < now()
  order by c.claimed_at
  limit 1
  for update skip locked;

  if v_reclaim_id is not null then
    update claims
    set claimed_by = p_worker_id,
        claimed_at = now(),
        lease_expires_at = now() + (p_lease_seconds || ' seconds')::interval
    where id = v_reclaim_id
    returning claims.from_key, claims.to_key into v_from, v_to;

    return query select v_reclaim_id, v_from::text, v_to::text;
    return;
  end if;

  v_chunk_size := v_run.chunk_size::numeric;
  v_end := v_run.end_key::numeric;
  v_total_zones := ceil((v_end - v_run.start_key::numeric + 1) / v_chunk_size);

  -- Clamp the requested batch to the run's actual zone count - only casts
  -- v_total_zones down to int once it's already proven smaller than
  -- p_batch_zones (an ordinary int), so this never risks overflowing on a
  -- puzzle-sized v_total_zones the way an unconditional cast would.
  v_batch := p_batch_zones;
  if v_total_zones < v_batch then
    v_batch := greatest(v_total_zones::int, 1);
  end if;

  for v_attempt in 1..20 loop
    v_start := floor(random() * greatest(v_total_zones - v_batch + 1, 1));

    begin
      return query
        insert into claims (run_id, zone_index, from_key, to_key, claimed_by, lease_expires_at)
        select
          p_run_id,
          gs.idx,
          (v_run.start_key::numeric + gs.idx * v_chunk_size)::text,
          least(v_run.start_key::numeric + gs.idx * v_chunk_size + v_chunk_size - 1, v_end)::text,
          p_worker_id,
          now() + (p_lease_seconds || ' seconds')::interval
        from generate_series(v_start, v_start + v_batch - 1, 1) as gs(idx)
        returning claims.id, claims.from_key, claims.to_key;
      return;
    exception when unique_violation then
      -- some zone in this block is already claimed - try a different start
    end;
  end loop;

  -- Same overflow guard as claim_next_chunk's own fallback, for the same
  -- reason - only reachable here for a small/test range in the first
  -- place, but never risk it on a puzzle-sized zone count.
  if v_total_zones > 9000000000000000000 then
    return;
  end if;

  while v_batch > 0 loop
    v_zone_index := null;
    select gs.idx into v_zone_index
    from generate_series(0, (v_total_zones - 1)::bigint) as gs(idx)
    where not exists (select 1 from claims c where c.run_id = p_run_id and c.zone_index = gs.idx)
    limit 1;

    exit when v_zone_index is null; -- truly nothing left

    v_from := v_run.start_key::numeric + v_zone_index * v_chunk_size;
    v_to := least(v_from + v_chunk_size - 1, v_end);

    begin
      insert into claims (run_id, zone_index, from_key, to_key, claimed_by, lease_expires_at)
      values (p_run_id, v_zone_index, v_from::text, v_to::text, p_worker_id, now() + (p_lease_seconds || ' seconds')::interval)
      returning id into v_reclaim_id;
      return query select v_reclaim_id, v_from::text, v_to::text;
      v_batch := v_batch - 1;
    exception when unique_violation then
      -- lost a race to someone else between the scan and the insert -
      -- loop again and find the next gap instead
    end;
  end loop;
end;
$$;

-- Batch version of complete_chunk, for a claim_next_batch result - marks
-- every claim id in the array done in one call instead of one round trip
-- per zone. Same claimed_by scoping/reasoning as complete_chunk.
create or replace function complete_chunk_batch(p_claim_ids bigint[], p_worker_id text)
returns void
language sql
security definer
set search_path = public
as $$
  update claims set status = 'done'
  where id = any(p_claim_ids) and claimed_by = p_worker_id and status = 'active';
$$;

-- Marks a run solved. Returns true only for the first caller to succeed,
-- so exactly one machine's alert reads as authoritative in the rare case
-- two machines find a match near-simultaneously.
create or replace function mark_solved(p_run_id text, p_worker_id text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count int;
begin
  update puzzle_runs set solved = true, solved_by = p_worker_id, solved_at = now()
  where id = p_run_id and solved = false;
  get diagnostics v_count = row_count;
  return v_count > 0;
end;
$$;

-- Aggregate progress for a run, for status/reporting. keys_claimed is
-- returned as text to avoid JSON-number precision loss on huge values.
create or replace function run_progress(p_run_id text)
returns table(zones_claimed bigint, zones_done bigint, keys_claimed text)
language sql
security definer
set search_path = public
as $$
  select
    count(*)::bigint,
    count(*) filter (where status = 'done')::bigint,
    coalesce(sum(to_key::numeric - from_key::numeric + 1), 0)::text
  from claims where run_id = p_run_id;
$$;

-- Tracks who's working on what, and (optionally) which BTC address to pay
-- if their machine is the one that finds a match - so neither "who do I
-- owe" nor "who does this worker_id even belong to" is a mystery when
-- `puzzle_runs.solved_by` (or just curiosity about who's helping) shows a
-- worker_id you don't otherwise recognize. Deliberately just a label
-- attached to a worker_id, not a verified identity - anyone could claim any
-- worker_id, same trust level as everything else here (this coordinates
-- good-faith contributors, it isn't an auth system). One row per worker_id,
-- kept current rather than appended - reflects "where's this worker right
-- now / where do I send money right now", not a full history of either.
create table if not exists contributors (
  worker_id text primary key,
  payout_address text,
  current_run_id text,
  last_seen_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

alter table contributors enable row level security;

-- Called once at startup by every distributed worker (CPU or GPU),
-- regardless of whether a payout address was given - so "who's working on
-- what" reflects every contributor who's ever run against any puzzle, not
-- only ones who happened to also register a payout address.
-- p_payout_address is optional (default null), and a null here does NOT
-- erase an already-registered address - coalesce keeps whatever's already
-- on file if this particular check-in didn't provide a new one.
create or replace function check_in_contributor(p_worker_id text, p_run_id text, p_payout_address text default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into contributors (worker_id, payout_address, current_run_id, last_seen_at)
  values (p_worker_id, p_payout_address, p_run_id, now())
  on conflict (worker_id) do update
    set current_run_id = excluded.current_run_id,
        last_seen_at = now(),
        payout_address = coalesce(excluded.payout_address, contributors.payout_address);
end;
$$;

-- For the owner to see who's working on what, or look up who to pay once a
-- run is solved - run these in the Supabase SQL editor (needs the secret/
-- service_role key's table access, which bypasses RLS - not exposed as a
-- publishable-key RPC, since there's no reason a distributed build needs to
-- read other contributors' info):
--   select worker_id, current_run_id, payout_address, last_seen_at
--   from contributors order by last_seen_at desc;
--
--   select r.id, r.solved_by, c.payout_address
--   from puzzle_runs r left join contributors c on c.worker_id = r.solved_by
--   where r.id = 'puzzle71';

-- Explicit grants rather than relying on default PUBLIC-executable
-- behavior - anon is the role Supabase's publishable key maps to.
grant execute on function ensure_run(text, text, text, text, text[]) to anon, authenticated;
grant execute on function get_run(text) to anon, authenticated;
grant execute on function claim_next_chunk(text, text, int) to anon, authenticated;
grant execute on function complete_chunk(bigint, text) to anon, authenticated;
grant execute on function claim_next_batch(text, text, int, int) to anon, authenticated;
grant execute on function complete_chunk_batch(bigint[], text) to anon, authenticated;
grant execute on function mark_solved(text, text) to anon, authenticated;
grant execute on function run_progress(text) to anon, authenticated;
grant execute on function check_in_contributor(text, text, text) to anon, authenticated;
