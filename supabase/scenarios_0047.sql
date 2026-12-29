-- Behaviour scenarios for 0047 (current_app_user: no PUBLIC / anon EXECUTE).
-- MANUAL script, for a local or branch database ONLY — never production: it
-- inserts fixtures and impersonates users inside one transaction that ends in
-- ROLLBACK. Run as the SQL-editor (postgres) user. Raises on failure; the
-- final notice means all passed.
--
-- Checks: anon (no JWT) gets 42501 calling current_app_user() and reading
-- users / jobs; every signed-in role still resolves itself through
-- current_app_user() and keeps its RLS reads; a SECURITY DEFINER RPC that uses
-- current_app_user() still works for a signed-in user.
-- For the full role x table matrix, also run scenarios_0046.sql Part A on a
-- 0046 and a 0047 database and diff: only `anon` lines may change, to 42501.

begin;

do $$
declare
  sa uuid := '47470000-0000-4000-8000-0000000000a1';
  sv uuid := '47470000-0000-4000-8000-0000000000f1';
  j1 uuid := '47470000-0000-4000-8000-0000000000e1';
begin
  insert into sites (id, name) values (sa, 'scn47 site A');
  insert into auth.users (id) values
    ('47470000-0000-4000-8000-0000000000b1'), ('47470000-0000-4000-8000-0000000000b2'),
    ('47470000-0000-4000-8000-0000000000b3'), ('47470000-0000-4000-8000-0000000000b4');
  insert into users (id, auth_id, name, role, site_id, active) values
    ('47470000-0000-4000-8000-0000000000c1', '47470000-0000-4000-8000-0000000000b1', 'scn47 admin',   'admin',   sa,   true),
    ('47470000-0000-4000-8000-0000000000c2', '47470000-0000-4000-8000-0000000000b2', 'scn47 manager', 'manager', sa,   true),
    ('47470000-0000-4000-8000-0000000000c3', '47470000-0000-4000-8000-0000000000b3', 'scn47 worker',  'worker',  sa,   true),
    ('47470000-0000-4000-8000-0000000000c4', '47470000-0000-4000-8000-0000000000b4', 'scn47 carasso', 'carasso', null, true);
  insert into user_sites (user_id, site_id) values ('47470000-0000-4000-8000-0000000000c4', sa);
  perform set_config('request.jwt.claims',
    json_build_object('sub', '47470000-0000-4000-8000-0000000000b1')::text, true);
  insert into services (id, name_en, catalog_number, worker_price, active)
    values (sv, 'scn47 service', 'SCN47', 10, false);
  perform set_config('request.jwt.claims', '', true);
  insert into service_client_prices (service_id, unit_price, total_price) values (sv, 100, 117);
  update services set active = true where id = sv;
  insert into jobs (id, site_id, worker_id, plate, vin, service_id) values
    (j1, sa, '47470000-0000-4000-8000-0000000000c3', '4747001', 'SCN47ZZZ000000001', sv);
end $$;

-- Runs p_q as p_who; returns the result text, or 'ERR <sqlstate>'.
create function pg_temp.s47(p_who text, p_q text) returns text
language plpgsql as $$
declare
  v_sub text := case p_who when 'admin'   then '47470000-0000-4000-8000-0000000000b1'
                           when 'manager' then '47470000-0000-4000-8000-0000000000b2'
                           when 'worker'  then '47470000-0000-4000-8000-0000000000b3'
                           when 'carasso' then '47470000-0000-4000-8000-0000000000b4' end;
  v_res text;
begin
  begin
    perform set_config('request.jwt.claims',
      case when v_sub is null then '{"role":"anon"}'
           else json_build_object('sub', v_sub, 'role', 'authenticated')::text end, true);
    perform set_config('request.jwt.claim.sub', coalesce(v_sub, ''), true);
    perform set_config('role', case when v_sub is null then 'anon' else 'authenticated' end, true);
    execute p_q into v_res;
    raise exception using errcode = 'P0001', message = 's47 done', detail = coalesce(v_res, '');
  exception when others then
    if sqlstate = 'P0001' and sqlerrm = 's47 done' then
      get stacked diagnostics v_res = pg_exception_detail;
    else
      v_res := 'ERR ' || sqlstate || case when sqlerrm like '%function current_app_user%' then ' cau' else '' end;
    end if;
  end;
  return v_res;
end $$;

do $$
declare
  r text;
  who text;
begin
  -- anon: no EXECUTE, so direct calls and RLS that calls it fail with 42501.
  r := pg_temp.s47('anon', 'select (select role::text from public.current_app_user())');
  if r <> 'ERR 42501 cau' then raise exception 'anon current_app_user(): expected ERR 42501 (current_app_user), got %', r; end if;
  r := pg_temp.s47('anon', 'select count(*)::text from users');
  if r <> 'ERR 42501 cau' then raise exception 'anon users read: expected ERR 42501 (current_app_user), got %', r; end if;
  r := pg_temp.s47('anon', 'select count(*)::text from jobs');
  if r <> 'ERR 42501 cau' then raise exception 'anon jobs read: expected ERR 42501 (current_app_user), got %', r; end if;

  -- signed-in roles: resolve themselves and keep their reads.
  foreach who in array array['admin', 'manager', 'worker', 'carasso'] loop
    r := pg_temp.s47(who, 'select (select role::text from public.current_app_user())');
    if r is distinct from who then raise exception '% current_app_user(): got %', who, r; end if;
    -- carasso reads jobs through the jobs_carasso view (0028), not the table.
    r := pg_temp.s47(who, case when who = 'carasso'
                               then $q$select count(*)::text from jobs_carasso where plate = '4747001'$q$
                               else $q$select count(*)::text from jobs where plate = '4747001'$q$ end);
    if r <> '1' then raise exception '% jobs read: expected 1, got %', who, r; end if;
    r := pg_temp.s47(who, $q$select count(*)::text from users where name like 'scn47 %'$q$);
    if r = '0' or r like 'ERR%' then raise exception '% users read: got %', who, r; end if;
  end loop;

  -- admin sees every scn47 user (users_select admin arm via current_app_user).
  r := pg_temp.s47('admin', $q$select count(*)::text from users where name like 'scn47 %'$q$);
  if r <> '4' then raise exception 'admin users read: expected 4, got %', r; end if;

  -- SECURITY DEFINER RPC that calls current_app_user() (owner-rights: unaffected).
  r := pg_temp.s47('admin', $q$select count(*)::text from public.list_staff() s where s.name like 'scn47 %'$q$);
  if r like 'ERR%' or r::int < 3 then raise exception 'admin list_staff(): expected the scn47 staff, got %', r; end if;

  raise notice 'scenarios_0047: all passed';
end $$;

rollback;
