-- ===========================================================================
-- 0046 — Supabase advisor cleanup (no behaviour change for any role)
--
-- Clears the actionable performance/security advisor warnings without changing
-- what any role can read or write, or what any trigger does:
--
--   1. users_select: auth.uid() -> (select auth.uid()), evaluated once per
--      query instead of per row (lint auth_rls_initplan).
--   2. The FOR ALL admin write policies on sites, users, user_sites,
--      job_client_prices and job_service_client_prices become INSERT / UPDATE /
--      DELETE policies with the same ADMIN expression, so a SELECT no longer
--      evaluates two permissive policies (lint multiple_permissive_policies).
--      Permissive policies are OR-ed, so the visible rows are the same:
--        - sites, users, user_sites: every SELECT policy already admits an
--          active admin through a row-independent arm, so the FOR ALL's SELECT
--          share was redundant (RETURNING, UPDATE/DELETE ... WHERE and upsert
--          included).
--        - the two price tables: the admin read moves into the existing
--          *_carasso SELECT policy as `ADMIN or (carasso expression)`; before =
--          ADMIN or CARASSO = after. alter policy keeps the 0038 names, so
--          verify_0038 stays green. The hide switch still applies only to the
--          carasso arm (admin always sees prices).
--      No TO clause, as before (roles {public}).
--   3. EXECUTE on every `returns trigger` function in public is revoked from
--      PUBLIC, anon and authenticated. Postgres checks EXECUTE on a trigger
--      function only at CREATE TRIGGER, never when it fires, and a trigger
--      function cannot be called directly (0A000), so nothing changes.
--      A loop, not a list: covers all 29 at 0045. Only postgres-owned
--      functions (a non-owner REVOKE only warns); verify_0046 flags leftovers.
--   4. Fixed search_path on the four functions that had none (lint
--      function_search_path_mutable). Their bodies use pg_catalog only.
--
-- NOT here (deliberately): revoking current_app_user() from PUBLIC (anon reads
-- of users, jobs etc. would go 200 [] -> 401; anon reads of sites are already
-- 401 today, because sites_select reads user_sites and anon has no grant
-- there; optional 0047, user decision) and FK indexes (dropped).
--
-- Base: 0001 (sites_write, users_write), 0019 (users_select), 0027
-- (user_sites_write, job_client_prices_admin), 0033
-- (job_service_client_prices_admin), 0038 (*_carasso price policies), 0034
-- (audit_diff). No later migration redefines these.
--
-- Deploy order: 0046 only; web and Worker unaffected. Re-runnable.
-- Check: supabase/verify_0046.sql (all ok); behaviour: scenarios_0046.sql on a
-- non-production copy.
--
-- Rollback: the down below. If 0038 is ever rolled back too, run its down only
-- AFTER this one (this down restores the 0038 *_carasso text).
--
-- Down-migration (restores the 0045 policies, the live ACLs captured
-- 2026-12-27/29, and the unset search_paths):
--   begin;
--   set local lock_timeout = '5s';
--   alter policy users_select on users
--     using (
--       auth_id = auth.uid()
--       or exists (select 1 from current_app_user() u where u.role in ('admin', 'manager'))
--     );
--   drop policy if exists sites_insert on sites;
--   drop policy if exists sites_update on sites;
--   drop policy if exists sites_delete on sites;
--   drop policy if exists sites_write on sites;
--   create policy sites_write on sites for all
--     using (exists (select 1 from current_app_user() u where u.role = 'admin'))
--     with check (exists (select 1 from current_app_user() u where u.role = 'admin'));
--   drop policy if exists users_insert on users;
--   drop policy if exists users_update on users;
--   drop policy if exists users_delete on users;
--   drop policy if exists users_write on users;
--   create policy users_write on users for all
--     using (exists (select 1 from current_app_user() u where u.role = 'admin'))
--     with check (exists (select 1 from current_app_user() u where u.role = 'admin'));
--   drop policy if exists user_sites_insert on user_sites;
--   drop policy if exists user_sites_update on user_sites;
--   drop policy if exists user_sites_delete on user_sites;
--   drop policy if exists user_sites_write on user_sites;
--   create policy user_sites_write on user_sites for all
--     using (exists (select 1 from current_app_user() u where u.role = 'admin'))
--     with check (exists (select 1 from current_app_user() u where u.role = 'admin'));
--   drop policy if exists job_client_prices_insert on job_client_prices;
--   drop policy if exists job_client_prices_update on job_client_prices;
--   drop policy if exists job_client_prices_delete on job_client_prices;
--   drop policy if exists job_client_prices_admin on job_client_prices;
--   create policy job_client_prices_admin on job_client_prices for all
--     using (exists (select 1 from current_app_user() u where u.role = 'admin'))
--     with check (exists (select 1 from current_app_user() u where u.role = 'admin'));
--   drop policy if exists job_service_client_prices_insert on job_service_client_prices;
--   drop policy if exists job_service_client_prices_update on job_service_client_prices;
--   drop policy if exists job_service_client_prices_delete on job_service_client_prices;
--   drop policy if exists job_service_client_prices_admin on job_service_client_prices;
--   create policy job_service_client_prices_admin on job_service_client_prices for all
--     using (exists (select 1 from current_app_user() u where u.role = 'admin'))
--     with check (exists (select 1 from current_app_user() u where u.role = 'admin'));
--   alter policy job_client_prices_carasso on job_client_prices
--     using (
--       exists (select 1 from current_app_user() u where u.role = 'carasso')
--       and can_view_job(job_client_prices.job_id)
--       and not coalesce((select a.value = 'true'::jsonb
--                         from app_settings a where a.key = 'hide_client_prices'), false)
--     );
--   alter policy job_service_client_prices_carasso on job_service_client_prices
--     using (
--       exists (select 1 from current_app_user() u where u.role = 'carasso')
--       and can_view_job(job_service_client_prices.job_id)
--       and not coalesce((select a.value = 'true'::jsonb
--                         from app_settings a where a.key = 'hide_client_prices'), false)
--     );
--   comment on policy job_client_prices_carasso on job_client_prices is null;
--   comment on policy job_service_client_prices_carasso on job_service_client_prices is null;
--   -- Live ACLs at 0045: PUBLIC on 8 trigger fns, anon on 3, authenticated on all 29.
--   grant execute on function jobs_apply_worker_price(), jobs_guard_coworkers(),
--     jobs_guard_worker_columns(), photos_stamp_video_expiry(),
--     service_client_prices_keep_active(), services_guard_worker_price(),
--     services_require_client_price(), set_updated_at() to public;
--   grant execute on function jobs_apply_worker_price(), services_guard_worker_price(),
--     set_updated_at() to anon;
--   grant execute on function job_billing_audit(), job_service_client_prices_audit(),
--     job_service_client_prices_sum(), job_services_audit(), job_services_guard(),
--     job_services_keep_one(), job_services_snapshot_client_prices(),
--     job_services_touch_job(), jobs_apply_worker_price(), jobs_audit(),
--     jobs_audit_on_behalf(), jobs_flag_duplicate(), jobs_guard_coworkers(),
--     jobs_guard_date(), jobs_guard_site(), jobs_guard_worker_columns(),
--     jobs_guard_worker_label(), jobs_seed_service(), meal_counts_audit(),
--     meal_counts_guard(), meal_roster_audit(), meal_roster_guard(), photos_audit(),
--     photos_guard_update(), photos_stamp_video_expiry(),
--     service_client_prices_keep_active(), services_guard_worker_price(),
--     services_require_client_price(), set_updated_at() to authenticated;
--   alter function set_updated_at() reset search_path;
--   alter function photos_stamp_video_expiry() reset search_path;
--   alter function photos_guard_update() reset search_path;
--   alter function audit_diff(jsonb, jsonb, text[]) reset search_path;
--   commit;
-- ===========================================================================

begin;
set local lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- 1. users_select: auth.uid() once per query (0019 text otherwise).
-- ---------------------------------------------------------------------------

alter policy users_select on users
  using (
    auth_id = (select auth.uid())
    or exists (select 1 from current_app_user() u where u.role in ('admin', 'manager'))
  );

-- ---------------------------------------------------------------------------
-- 2. FOR ALL admin write policies -> INSERT / UPDATE / DELETE, same ADMIN
--    expression. Drop-if-exists first so a re-run recreates them identically.
-- ---------------------------------------------------------------------------

-- sites (0001)
drop policy if exists sites_write  on sites;
drop policy if exists sites_insert on sites;
drop policy if exists sites_update on sites;
drop policy if exists sites_delete on sites;
create policy sites_insert on sites for insert
  with check (exists (select 1 from current_app_user() u where u.role = 'admin'));
create policy sites_update on sites for update
  using (exists (select 1 from current_app_user() u where u.role = 'admin'))
  with check (exists (select 1 from current_app_user() u where u.role = 'admin'));
create policy sites_delete on sites for delete
  using (exists (select 1 from current_app_user() u where u.role = 'admin'));

-- users (0001)
drop policy if exists users_write  on users;
drop policy if exists users_insert on users;
drop policy if exists users_update on users;
drop policy if exists users_delete on users;
create policy users_insert on users for insert
  with check (exists (select 1 from current_app_user() u where u.role = 'admin'));
create policy users_update on users for update
  using (exists (select 1 from current_app_user() u where u.role = 'admin'))
  with check (exists (select 1 from current_app_user() u where u.role = 'admin'));
create policy users_delete on users for delete
  using (exists (select 1 from current_app_user() u where u.role = 'admin'));

-- user_sites (0027)
drop policy if exists user_sites_write  on user_sites;
drop policy if exists user_sites_insert on user_sites;
drop policy if exists user_sites_update on user_sites;
drop policy if exists user_sites_delete on user_sites;
create policy user_sites_insert on user_sites for insert
  with check (exists (select 1 from current_app_user() u where u.role = 'admin'));
create policy user_sites_update on user_sites for update
  using (exists (select 1 from current_app_user() u where u.role = 'admin'))
  with check (exists (select 1 from current_app_user() u where u.role = 'admin'));
create policy user_sites_delete on user_sites for delete
  using (exists (select 1 from current_app_user() u where u.role = 'admin'));

-- job_client_prices (0027); admin read moves into job_client_prices_carasso.
drop policy if exists job_client_prices_admin  on job_client_prices;
drop policy if exists job_client_prices_insert on job_client_prices;
drop policy if exists job_client_prices_update on job_client_prices;
drop policy if exists job_client_prices_delete on job_client_prices;
create policy job_client_prices_insert on job_client_prices for insert
  with check (exists (select 1 from current_app_user() u where u.role = 'admin'));
create policy job_client_prices_update on job_client_prices for update
  using (exists (select 1 from current_app_user() u where u.role = 'admin'))
  with check (exists (select 1 from current_app_user() u where u.role = 'admin'));
create policy job_client_prices_delete on job_client_prices for delete
  using (exists (select 1 from current_app_user() u where u.role = 'admin'));

alter policy job_client_prices_carasso on job_client_prices
  using (
    exists (select 1 from current_app_user() u where u.role = 'admin')
    or (
      exists (select 1 from current_app_user() u where u.role = 'carasso')
      and can_view_job(job_client_prices.job_id)
      and not coalesce((select a.value = 'true'::jsonb
                        from app_settings a where a.key = 'hide_client_prices'), false)
    )
  );
comment on policy job_client_prices_carasso on job_client_prices is
  'SELECT for admin (always) and carasso (own sites, unless hide_client_prices). '
  'Admin arm merged in by 0046 from the former job_client_prices_admin FOR ALL.';

-- job_service_client_prices (0033); same shape.
drop policy if exists job_service_client_prices_admin  on job_service_client_prices;
drop policy if exists job_service_client_prices_insert on job_service_client_prices;
drop policy if exists job_service_client_prices_update on job_service_client_prices;
drop policy if exists job_service_client_prices_delete on job_service_client_prices;
create policy job_service_client_prices_insert on job_service_client_prices for insert
  with check (exists (select 1 from current_app_user() u where u.role = 'admin'));
create policy job_service_client_prices_update on job_service_client_prices for update
  using (exists (select 1 from current_app_user() u where u.role = 'admin'))
  with check (exists (select 1 from current_app_user() u where u.role = 'admin'));
create policy job_service_client_prices_delete on job_service_client_prices for delete
  using (exists (select 1 from current_app_user() u where u.role = 'admin'));

alter policy job_service_client_prices_carasso on job_service_client_prices
  using (
    exists (select 1 from current_app_user() u where u.role = 'admin')
    or (
      exists (select 1 from current_app_user() u where u.role = 'carasso')
      and can_view_job(job_service_client_prices.job_id)
      and not coalesce((select a.value = 'true'::jsonb
                        from app_settings a where a.key = 'hide_client_prices'), false)
    )
  );
comment on policy job_service_client_prices_carasso on job_service_client_prices is
  'SELECT for admin (always) and carasso (own sites, unless hide_client_prices). '
  'Admin arm merged in by 0046 from the former job_service_client_prices_admin FOR ALL.';

-- ---------------------------------------------------------------------------
-- 3. Trigger functions: no EXECUTE for PUBLIC, anon, authenticated.
--    (service_role and the owner keep theirs.) Extension-owned functions are
--    skipped; so are functions not owned by postgres (a non-owner REVOKE only
--    warns — verify_0046 reports any that remain).
-- ---------------------------------------------------------------------------

do $$
declare
  f regprocedure;
begin
  for f in
    select p.oid::regprocedure
    from pg_proc p
    where p.pronamespace = 'public'::regnamespace
      and p.prorettype = 'trigger'::regtype
      and p.proowner = 'postgres'::regrole
      and not exists (select 1 from pg_depend d
                      where d.classid = 'pg_proc'::regclass and d.objid = p.oid
                        and d.deptype = 'e')
  loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- 4. Fixed search_path (all security invoker; bodies use pg_catalog only).
-- ---------------------------------------------------------------------------

alter function set_updated_at() set search_path = public;
alter function photos_stamp_video_expiry() set search_path = public;
alter function photos_guard_update() set search_path = public;
alter function audit_diff(jsonb, jsonb, text[]) set search_path = public;

commit;
