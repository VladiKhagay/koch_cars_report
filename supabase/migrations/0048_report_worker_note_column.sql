-- ===========================================================================
-- 0048 — customer report: allow a "Worker note" column in the saved layout
--
-- update_customer_report_config() rejects any column key it does not list. This
-- adds `worker_note` to that list; the rest of the function is 0027's, unchanged.
-- No data access changes: jobs_manager and jobs_carasso already return
-- worker_note to the roles that export (manager, admin, Carasso).
--
-- The stored layout is NOT touched: a layout without the key shows the column
-- switched off by default. An admin can turn it on for everyone; anyone who
-- exports can turn it on for their own download.
--
-- Deploy order: 0048 -> web. The new web sends the new key on every layout
-- save, so without 0048 saving the layout fails ("unknown or forbidden column
-- key"). The old web is unaffected by 0048. Re-runnable.
-- Check: supabase/verify_0048.sql (all ok).
--
-- Rollback: web first, then this down (the 0027 body). A stored `worker_note`
-- entry may stay: the old web ignores keys it does not know.
--
--   create or replace function update_customer_report_config(new_config jsonb)
--   returns void
--   language plpgsql
--   security definer
--   set search_path = public
--   as $$
--   begin
--     if not exists (select 1 from current_app_user() u where u.role = 'admin') then
--       raise exception 'forbidden';
--     end if;
--
--     -- coalesce: jsonb_typeof(NULL) is NULL, and `NULL <> 'array'` would let a
--     -- config with no "columns" key slip through the check.
--     if coalesce(jsonb_typeof(new_config), '') <> 'object'
--        or coalesce(jsonb_typeof(new_config -> 'columns'), '') <> 'array' then
--       raise exception 'invalid config: expected { "columns": [...] }';
--     end if;
--
--     -- The allowlist. Worker PAY (`worker_price`) is absent on purpose and must
--     -- stay absent. The client price keys are allowed here because the layout is
--     -- one shared document; the web client strips them for managers, who also
--     -- cannot read the prices at all.
--     if exists (
--       select 1
--       from jsonb_array_elements(new_config -> 'columns') as entry
--       where jsonb_typeof(entry) <> 'object'
--          or entry ->> 'key' is null
--          or entry ->> 'key' not in (
--               'date', 'site', 'brand', 'plate', 'vin', 'service', 'catalog_number',
--               'billing_code', 'worker', 'client_unit_price', 'client_total_price'
--             )
--     ) then
--       raise exception 'invalid config: unknown or forbidden column key';
--     end if;
--
--     update app_settings set value = new_config, updated_at = now()
--     where key = 'customer_report_config';
--   end;
--   $$;
--
--   revoke all on function update_customer_report_config(jsonb) from public, anon;
--   grant execute on function update_customer_report_config(jsonb) to authenticated;
-- ===========================================================================

begin;
set local lock_timeout = '5s';

create or replace function update_customer_report_config(new_config jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not exists (select 1 from current_app_user() u where u.role = 'admin') then
    raise exception 'forbidden';
  end if;

  -- coalesce: jsonb_typeof(NULL) is NULL, and `NULL <> 'array'` would let a
  -- config with no "columns" key slip through the check.
  if coalesce(jsonb_typeof(new_config), '') <> 'object'
     or coalesce(jsonb_typeof(new_config -> 'columns'), '') <> 'array' then
    raise exception 'invalid config: expected { "columns": [...] }';
  end if;

  -- The allowlist. Worker PAY (`worker_price`) is absent on purpose and must
  -- stay absent, and so must `manager_note`. The client price keys are allowed
  -- here because the layout is one shared document; the web client strips them
  -- for managers, who also cannot read the prices at all.
  if exists (
    select 1
    from jsonb_array_elements(new_config -> 'columns') as entry
    where jsonb_typeof(entry) <> 'object'
       or entry ->> 'key' is null
       or entry ->> 'key' not in (
            'date', 'site', 'brand', 'plate', 'vin', 'service', 'catalog_number',
            'billing_code', 'worker', 'client_unit_price', 'client_total_price',
            'worker_note'
          )
  ) then
    raise exception 'invalid config: unknown or forbidden column key';
  end if;

  update app_settings set value = new_config, updated_at = now()
  where key = 'customer_report_config';
end;
$$;

revoke all on function update_customer_report_config(jsonb) from public, anon;
grant execute on function update_customer_report_config(jsonb) to authenticated;

commit;
