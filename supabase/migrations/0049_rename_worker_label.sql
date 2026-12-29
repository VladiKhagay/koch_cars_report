-- ===========================================================================
-- 0049 — managers/admins may correct a typed worker name
--
-- jobs_guard_worker_label() (0040) refused every change to jobs.worker_label
-- after insert, so a misspelled name could not be fixed. It now lets a
-- manager/admin replace an EXISTING label with another one. The rest is 0040's:
--   * an unlabelled job never gains a label (42501): a label takes the job out
--     of its owner's pay, so that would strip a worker's pay
--   * moving the job to another owner still clears the label
--   * a worker's write is still silently reverted
-- Which jobs a manager/admin may update is jobs_update's, unchanged. The CHECK
-- still limits the text, and jobs_audit (0040) already logs the change.
--
-- Deploy order: 0049 -> web. The new web sends renames, which 0040 refuses.
-- The old web is unaffected by 0049. Re-runnable.
-- Check: supabase/verify_0049.sql (all ok).
--
-- Rollback: web first, then this down (the 0040 body). Renamed labels stay.
--
--   create or replace function jobs_guard_worker_label()
--   returns trigger
--   language plpgsql
--   security definer
--   set search_path = public
--   as $$
--   declare
--     caller users;
--   begin
--     new.worker_label := nullif(btrim(new.worker_label), '');
--
--     select * into caller from current_app_user();
--     if caller.id is null or tg_op = 'INSERT' then
--       return new;
--     end if;
--
--     if caller.role = 'worker' then
--       new.worker_label := old.worker_label;
--     elsif new.worker_id is distinct from old.worker_id then
--       new.worker_label := null;
--     elsif new.worker_label is distinct from old.worker_label and new.worker_label is not null then
--       raise exception 'worker_label can only be set when the job is created' using errcode = '42501';
--     end if;
--
--     return new;
--   end;
--   $$;
-- ===========================================================================

begin;
set local lock_timeout = '5s';

create or replace function jobs_guard_worker_label()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  caller users;
begin
  new.worker_label := nullif(btrim(new.worker_label), '');

  select * into caller from current_app_user();
  if caller.id is null or tg_op = 'INSERT' then
    return new;
  end if;

  if caller.role = 'worker' then
    new.worker_label := old.worker_label;
  elsif new.worker_id is distinct from old.worker_id then
    new.worker_label := null;
  elsif old.worker_label is null and new.worker_label is not null then
    raise exception 'worker_label can only be added when the job is created' using errcode = '42501';
  end if;

  return new;
end;
$$;

revoke all on function jobs_guard_worker_label() from public, anon, authenticated;

commit;
