-- BitCrack2 distributed coordination schema.
--
-- Run this once in the Supabase SQL editor for a new project. It creates a
-- claim-based work queue for coordinating multiple machines searching the
-- same puzzle range without duplicating work.
--
-- Design note: puzzle ranges are far too large to pre-create one row per
-- chunk (puzzle #71 alone would need ~10^14 rows at a sane chunk size).
-- Instead, `puzzle_runs.next_cursor` advances monotonically as machines
-- claim work, and `claims` only ever holds rows for chunks that have
-- actually been claimed - bounded by how much work has really happened,
-- not by the theoretical size of the range.
--
-- Security note: this schema has no RLS policies, i.e. it is NOT safe to
-- query with Supabase's anon/public key. BitCrack2 only ever uses the
-- service_role key, which bypasses RLS by design and must be kept secret
-- (env var only, never committed) - treat it like the Discord webhook URL.
-- The private key of a found puzzle is never written here; only a solved
-- flag and which machine found it.

create table if not exists puzzle_runs (
  id text primary key,                    -- e.g. 'puzzle71' or 'range_<start>_<end>'
  start_key text not null,                -- decimal BigInt string
  end_key text not null,                  -- decimal BigInt string
  next_cursor text not null,              -- next unclaimed key, decimal BigInt string
  chunk_size text not null,               -- keys per claim, decimal BigInt string
  target_hash160s text[] not null,
  solved boolean not null default false,
  solved_by text,
  solved_at timestamptz,
  created_at timestamptz not null default now()
);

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

create index if not exists claims_run_status_idx on claims (run_id, status);

-- Atomically hands out the next chunk of work for a run: first tries to
-- reclaim an expired lease (crash recovery), otherwise advances the shared
-- cursor. Returns zero rows if the run is already solved or fully claimed.
-- `for update skip locked` is the standard race-safe Postgres job-queue
-- pattern - two concurrent callers can never be handed the same chunk.
create or replace function claim_next_chunk(p_run_id text, p_worker_id text, p_lease_seconds int)
returns table(claim_id bigint, from_key text, to_key text)
language plpgsql
as $$
declare
  v_run puzzle_runs%rowtype;
  v_claim_id bigint;
  v_from numeric;
  v_to numeric;
  v_chunk_size numeric;
  v_end numeric;
begin
  -- Lock and check `solved` FIRST, before even considering reclaiming an
  -- expired lease - otherwise a solved run could still hand out an old
  -- expired-lease chunk to a worker that hasn't heard the run is done yet.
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
  v_from := v_run.next_cursor::numeric;
  if v_from > v_end then
    return; -- fully claimed, nothing left
  end if;
  v_to := least(v_from + v_chunk_size - 1, v_end);

  update puzzle_runs set next_cursor = (v_to + 1)::text where id = p_run_id;

  insert into claims (run_id, from_key, to_key, claimed_by, lease_expires_at)
  values (p_run_id, v_from::text, v_to::text, p_worker_id, now() + (p_lease_seconds || ' seconds')::interval)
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
as $$
  update claims set status = 'done'
  where id = p_claim_id and claimed_by = p_worker_id and status = 'active';
$$;

-- Marks a run solved. Returns true only for the first caller to succeed,
-- so exactly one machine's alert reads as authoritative in the rare case
-- two machines find a match near-simultaneously.
create or replace function mark_solved(p_run_id text, p_worker_id text)
returns boolean
language plpgsql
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
