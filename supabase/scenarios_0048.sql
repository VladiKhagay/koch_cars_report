-- Behaviour scenarios for 0048 (Worker note in the customer-report layout).
-- MANUAL script, for a local or branch database ONLY — never production: it
-- inserts fixtures, impersonates users and saves a layout inside one
-- transaction that ends in ROLLBACK. Run as the SQL-editor (postgres) user.
-- Raises on failure; the final notice means all passed.

begin;

insert into sites (id, name) values ('48480000-0000-4000-8000-0000000000a1', 'scn48 site');
insert into auth.users (id) values
  ('48480000-0000-4000-8000-0000000000b1'), ('48480000-0000-4000-8000-0000000000b2'),
  ('48480000-0000-4000-8000-0000000000b3'), ('48480000-0000-4000-8000-0000000000b4');
insert into users (id, auth_id, name, role, site_id, active) values
  ('48480000-0000-4000-8000-0000000000c1', '48480000-0000-4000-8000-0000000000b1', 'scn48 admin',   'admin',   '48480000-0000-4000-8000-0000000000a1', true),
  ('48480000-0000-4000-8000-0000000000c2', '48480000-0000-4000-8000-0000000000b2', 'scn48 manager', 'manager', '48480000-0000-4000-8000-0000000000a1', true),
  ('48480000-0000-4000-8000-0000000000c3', '48480000-0000-4000-8000-0000000000b3', 'scn48 worker',  'worker',  '48480000-0000-4000-8000-0000000000a1', true),
  ('48480000-0000-4000-8000-0000000000c4', '48480000-0000-4000-8000-0000000000b4', 'scn48 carasso', 'carasso', null, true);

-- Saves p_config as p_who ('anon' = no user). Returns 'saved' or the error text.
create function pg_temp.s48(p_who text, p_config jsonb) returns text
language plpgsql as $$
declare
  v_sub text := case p_who when 'admin'   then '48480000-0000-4000-8000-0000000000b1'
                           when 'manager' then '48480000-0000-4000-8000-0000000000b2'
                           when 'worker'  then '48480000-0000-4000-8000-0000000000b3'
                           when 'carasso' then '48480000-0000-4000-8000-0000000000b4' end;
  v_res text := 'saved';
begin
  perform set_config('request.jwt.claims', coalesce(json_build_object('sub', v_sub, 'role', 'authenticated')::text, ''), true);
  perform set_config('request.jwt.claim.sub', coalesce(v_sub, ''), true);
  perform set_config('role', case when v_sub is null then 'anon' else 'authenticated' end, true);
  begin
    perform public.update_customer_report_config(p_config);
  exception when others then
    v_res := sqlerrm;
  end;
  perform set_config('role', 'none', true);
  return v_res;
end $$;

do $$
declare
  good jsonb := '{"columns": [{"key": "worker_note", "visible": true}, {"key": "date", "visible": true}, {"key": "site", "visible": true},
    {"key": "brand", "visible": true}, {"key": "plate", "visible": true}, {"key": "vin", "visible": true}, {"key": "service", "visible": true},
    {"key": "catalog_number", "visible": false}, {"key": "billing_code", "visible": true}, {"key": "worker", "visible": true},
    {"key": "client_unit_price", "visible": true}, {"key": "client_total_price", "visible": true}]}';
  before jsonb := (select value from app_settings where key = 'customer_report_config');
  who text;
  bad text;
  r text;
begin
  -- Nobody but an admin, and nothing is written.
  foreach who in array array['manager', 'worker', 'carasso'] loop
    r := pg_temp.s48(who, good);
    if r <> 'forbidden' then raise exception '% save: expected forbidden, got %', who, r; end if;
  end loop;
  r := pg_temp.s48('anon', good);
  if r not like 'permission denied%' then raise exception 'anon save: expected permission denied, got %', r; end if;

  -- Pay, the manager note and unknown keys stay out, even beside valid ones.
  foreach bad in array array['worker_price', 'manager_note', 'salary', 'WORKER_NOTE'] loop
    r := pg_temp.s48('admin', jsonb_build_object('columns', good -> 'columns' || jsonb_build_object('key', bad, 'visible', true)));
    if r <> 'invalid config: unknown or forbidden column key' then raise exception 'key %: got %', bad, r; end if;
  end loop;
  r := pg_temp.s48('admin', '{}');
  if r not like 'invalid config: expected%' then raise exception 'no columns: got %', r; end if;
  if (select value from app_settings where key = 'customer_report_config') is distinct from before then
    raise exception 'a rejected save changed the layout';
  end if;

  -- The whole list the web sends, with the note first.
  r := pg_temp.s48('admin', good);
  if r <> 'saved' then raise exception 'admin save: got %', r; end if;
  if (select value from app_settings where key = 'customer_report_config') is distinct from good then
    raise exception 'saved layout differs from what was sent';
  end if;

  raise notice 'scenarios_0048: all passed';
end $$;

rollback;
