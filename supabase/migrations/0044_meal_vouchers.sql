-- 0044: monthly meal-voucher counts per site (brief: docs/journal/archive/meal-vouchers.md).
--
-- Each site keeps a roster of free-text names (not app users) and, per name
-- per month, a voucher count that accounting reads from an Excel export.
--
-- Decisions (grilling 2026-12-07), enforced here, never only in the UI:
--   * meal_roster: per-site names, 1..60 characters, the character rules of
--     jobs.worker_label (0040) plus "trimmed" (no leading/trailing whitespace,
--     NBSP and the other Unicode spaces JS trim() strips included). Unique
--     per site among LIVE names, case-insensitive (23505). Soft delete only
--     (deleted_at, stamped now() by the guard whatever the client sends);
--     a deleted name is never un-deleted or re-dated (22023): typing it
--     again adds a fresh entry, and its old counts stay on the old id. A
--     rename changes past months too (it fixes a typo). site_id is fixed:
--     authenticated may insert (site_id, name) and update (name, deleted_at)
--     only.
--   * meal_counts: one row per name per month (PK), month is the 1st, count
--     0..999. No entry reads as 0. roster_id and month never change on UPDATE
--     (22023). A month after the current one in Israel time (Asia/Jerusalem)
--     is refused (22023) for any signed-in caller; past months stay editable
--     (no month lock, audited instead). Table-level insert/update stays: a
--     PostgREST upsert writes every column, and the guard compares with IS
--     DISTINCT FROM, so re-sending the same key passes.
--   * Access: admin any site; manager only current_app_user().site_id; workers,
--     carasso and anon nothing. RLS select/insert/update, no DELETE policy
--     and DELETE/TRUNCATE revoked (a hard delete raises 42501).
--   * Audit: AFTER triggers (security definer) write meal_audit with who, when
--     and {col: {from, to}} (audit_diff, 0034) for every manager/admin change.
--     meal_audit has RLS on, no policy and no grant to authenticated/anon:
--     read in the SQL editor only.
--   * Every FK to sites is NO ACTION (verify_0041): a site with any roster or
--     audit row can no longer be deleted (23503; the admin disables it).
--   * Concurrency: last write wins on a count (no version column).
--
-- Deploy order: 0044 -> web. The old web never reads these tables.
--
-- Rollback: redeploy the previous web build and KEEP the tables: they hold
-- accounting data and its audit trail. The DOWN at the bottom is only for a
-- database with no real data in them.

begin;
set local lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------

create table meal_roster (
  id         uuid primary key default gen_random_uuid(),
  site_id    uuid not null references sites (id),
  name       text not null
    constraint meal_roster_name_check
    check (char_length(name) between 1 and 60
           and name !~ '[\u0001-\u001F\u007F-\u009F\u00AD\u061C\u200B-\u200F\u2028-\u202E\u2060-\u2069\uFEFF]'
           and name !~ '^[[:space:]\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]'
           and name !~ '[[:space:]\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]$'),
  created_at timestamptz not null default now(),
  deleted_at timestamptz
);

comment on table meal_roster is
  'Per-site names for meal vouchers (0044). Free text, not app users. Soft delete only; a deleted name is re-added as a new row.';

create unique index meal_roster_live_name_key
  on meal_roster (site_id, lower(name)) where deleted_at is null;

create table meal_counts (
  roster_id uuid not null references meal_roster (id),
  month     date not null constraint meal_counts_month_check check (extract(day from month) = 1),
  count     int  not null constraint meal_counts_count_check check (count between 0 and 999),
  primary key (roster_id, month)
);

comment on table meal_counts is
  'Meal vouchers per roster name per month (0044). month is the 1st; no row = 0.';

create table meal_audit (
  id        bigint generated always as identity primary key,
  site_id   uuid not null references sites (id),
  roster_id uuid not null references meal_roster (id),
  month     date,
  user_id   uuid references users (id),
  action    text not null,
  changes   jsonb not null,
  at        timestamptz not null default now()
);

comment on table meal_audit is
  'Trigger-written history of meal_roster / meal_counts changes by managers and admins (0044). No policy: SQL editor only.';

alter table meal_roster enable row level security;
alter table meal_counts enable row level security;
alter table meal_audit  enable row level security;

-- ---------------------------------------------------------------------------
-- 2. Policies: admin any site, manager their own. No DELETE policy.
-- ---------------------------------------------------------------------------

create policy meal_roster_select on meal_roster for select
  using (exists (select 1 from current_app_user() u
                 where u.role = 'admin' or (u.role = 'manager' and u.site_id = meal_roster.site_id)));

create policy meal_roster_insert on meal_roster for insert
  with check (exists (select 1 from current_app_user() u
                      where u.role = 'admin' or (u.role = 'manager' and u.site_id = meal_roster.site_id)));

create policy meal_roster_update on meal_roster for update
  using (exists (select 1 from current_app_user() u
                 where u.role = 'admin' or (u.role = 'manager' and u.site_id = meal_roster.site_id)))
  with check (exists (select 1 from current_app_user() u
                      where u.role = 'admin' or (u.role = 'manager' and u.site_id = meal_roster.site_id)));

create policy meal_counts_select on meal_counts for select
  using (exists (select 1 from meal_roster r join current_app_user() u on true
                 where r.id = meal_counts.roster_id
                   and (u.role = 'admin' or (u.role = 'manager' and u.site_id = r.site_id))));

create policy meal_counts_insert on meal_counts for insert
  with check (exists (select 1 from meal_roster r join current_app_user() u on true
                      where r.id = meal_counts.roster_id
                        and (u.role = 'admin' or (u.role = 'manager' and u.site_id = r.site_id))));

create policy meal_counts_update on meal_counts for update
  using (exists (select 1 from meal_roster r join current_app_user() u on true
                 where r.id = meal_counts.roster_id
                   and (u.role = 'admin' or (u.role = 'manager' and u.site_id = r.site_id))))
  with check (exists (select 1 from meal_roster r join current_app_user() u on true
                      where r.id = meal_counts.roster_id
                        and (u.role = 'admin' or (u.role = 'manager' and u.site_id = r.site_id))));

-- ---------------------------------------------------------------------------
-- 3. Grants (Supabase grants new tables to anon and authenticated by default)
-- ---------------------------------------------------------------------------

revoke all on meal_roster, meal_counts, meal_audit from anon;
revoke all on meal_audit from authenticated;
revoke delete, truncate, references, trigger on meal_roster, meal_counts from authenticated;

-- site_id is fixed once written; id, created_at come from defaults.
revoke insert, update on meal_roster from authenticated;
grant insert (site_id, name) on meal_roster to authenticated;
grant update (name, deleted_at) on meal_roster to authenticated;

-- ---------------------------------------------------------------------------
-- 4. Guards (BEFORE, security invoker: they only read NEW/OLD and the clock)
-- ---------------------------------------------------------------------------

create or replace function meal_counts_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'UPDATE'
     and (new.roster_id is distinct from old.roster_id or new.month is distinct from old.month) then
    raise exception 'a meal count''s name and month cannot change' using errcode = '22023';
  end if;
  -- No JWT (SQL editor, service role) is not restricted, as 0021/0043.
  if auth.uid() is not null
     and new.month > date_trunc('month', now() at time zone 'Asia/Jerusalem')::date then
    raise exception 'meal counts for a future month cannot be entered' using errcode = '22023';
  end if;
  return new;
end;
$$;

revoke all on function meal_counts_guard() from public, anon;

create trigger meal_counts_guard
  before insert or update on meal_counts
  for each row execute function meal_counts_guard();

create or replace function meal_roster_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  -- Once deleted, deleted_at is final: no un-delete, no re-timing.
  if old.deleted_at is not null and new.deleted_at is distinct from old.deleted_at then
    raise exception 'a deleted name cannot be restored or re-dated; add it again' using errcode = '22023';
  end if;
  -- The delete time is the server's, never the client's (no backdating).
  if old.deleted_at is null and new.deleted_at is not null then
    new.deleted_at := now();
  end if;
  return new;
end;
$$;

revoke all on function meal_roster_guard() from public, anon;

create trigger meal_roster_guard
  before update on meal_roster
  for each row execute function meal_roster_guard();

-- ---------------------------------------------------------------------------
-- 5. Audit (AFTER, security definer: authenticated cannot write meal_audit)
-- ---------------------------------------------------------------------------

create or replace function meal_roster_audit()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  caller users;
  diff   jsonb;
begin
  select * into caller from current_app_user();
  if caller.id is null or caller.role not in ('manager', 'admin') then
    return null;
  end if;

  diff := audit_diff(to_jsonb(old), to_jsonb(new), array['name', 'deleted_at']);
  if diff = '{}'::jsonb then
    return null;
  end if;

  insert into meal_audit (site_id, roster_id, month, user_id, action, changes)
  values (new.site_id, new.id, null, caller.id,
          case when tg_op = 'INSERT' then 'meal_name_add'
               when old.deleted_at is null and new.deleted_at is not null then 'meal_name_delete'
               else 'meal_name_update' end,
          diff);
  return null;
end;
$$;

revoke all on function meal_roster_audit() from public, anon;

create trigger meal_roster_audit
  after insert or update on meal_roster
  for each row execute function meal_roster_audit();

create or replace function meal_counts_audit()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  caller users;
  diff   jsonb;
begin
  select * into caller from current_app_user();
  if caller.id is null or caller.role not in ('manager', 'admin') then
    return null;
  end if;

  diff := audit_diff(to_jsonb(old), to_jsonb(new), array['count']);
  if diff = '{}'::jsonb then
    return null;
  end if;

  insert into meal_audit (site_id, roster_id, month, user_id, action, changes)
  select r.site_id, new.roster_id, new.month, caller.id, 'meal_count', diff
  from meal_roster r where r.id = new.roster_id;
  return null;
end;
$$;

revoke all on function meal_counts_audit() from public, anon;

create trigger meal_counts_audit
  after insert or update on meal_counts
  for each row execute function meal_counts_audit();

commit;

-- ---------------------------------------------------------------------------
-- DOWN (manual) -- ONLY IF NO REAL DATA: it drops every count and its audit.
-- With real data, roll back by redeploying the previous web build and keep
-- the tables. Run the web rollback first either way.
-- ---------------------------------------------------------------------------
-- begin;
-- set local lock_timeout = '5s';
-- drop table if exists meal_audit;
-- drop table if exists meal_counts;
-- drop table if exists meal_roster;
-- drop function if exists meal_counts_guard();
-- drop function if exists meal_roster_guard();
-- drop function if exists meal_roster_audit();
-- drop function if exists meal_counts_audit();
-- commit;
