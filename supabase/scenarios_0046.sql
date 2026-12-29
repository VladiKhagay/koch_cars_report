-- Behaviour scenarios for 0046 (advisor cleanup: policy split, trigger
-- function EXECUTE revokes, fixed search_path).
-- MANUAL script, for a local or branch database ONLY — never production:
-- it inserts fixture sites, users, jobs and prices, flips hide_client_prices
-- and impersonates users. Everything runs in one transaction that ends in
-- ROLLBACK, so nothing is kept.
--
-- Fixtures are self-contained (fixed ids 46460000-…, names 'scn46 …'); only
-- fixture rows are reported, so other data in the database does not matter.
-- Run as the SQL-editor (postgres) user.
--
-- Part A — role × table × operation matrix. Runs on a 0045 AND a 0046
--   database; the printed table must be IDENTICAL on both (diff the output).
--   Roles: anon, worker, manager, admin, carasso (viewer), inactive (a
--   deactivated worker). Tables: sites, users, user_sites, job_client_prices,
--   job_service_client_prices. Ops: select, insert, update, delete, each with
--   RETURNING (as PostgREST sends it), plus an admin-style upsert on
--   job_service_client_prices, and the price reads again with the hide switch
--   ON (the cell that catches a bad admin/carasso merge). Each cell runs in
--   its own subtransaction and is rolled back, so cells don't affect each
--   other. Result = row count and the fixture labels returned, or the SQLSTATE
--   and message. Hard checks after the printout raise on: admin price reads
--   (switch off and on), viewer price reads, and any write by a non-admin
--   that touches a row (or an admin write that doesn't).
-- Part C — trigger smoke as normal (authenticated) roles for the trigger paths
--   the older scenarios don't cover: services guards, client-price keep-active,
--   job insert (worker column guard, co-worker guard, duplicate flag,
--   worker-price stamp, service seed, client-price snapshot and sum), job update (date guard, updated_at, audit), service
--   lines (guard, touch, audit, keep-one), price edit (audit, sum), billing
--   (audit, updated_at), photos (video expiry, update guard, audit). Raises on
--   failure; the final notice means all passed. Passes on 0045 and on 0046
--   (0046 revokes EXECUTE on trigger functions; triggers must still fire).
--   Meal triggers are covered by scenarios_0044, site move by scenarios_0043,
--   worker label and on-behalf audit by scenarios_0040.

begin;

-- ---------------------------------------------------------------- fixtures
create temp table s46_label (id uuid primary key, label text not null) on commit drop;
create temp table s46_who (who text primary key, sub uuid) on commit drop;
create temp table s46_out (seq serial, who text, tbl text, op text, result text) on commit drop;
grant select on s46_label, s46_who to public;

do $$
declare
  sa uuid := '46460000-0000-4000-8000-0000000000a1';  -- site A: viewer linked
  sb uuid := '46460000-0000-4000-8000-0000000000a2';  -- site B: not linked
  sd uuid := '46460000-0000-4000-8000-0000000000a3';  -- site D: no children (delete target)
  sv uuid := '46460000-0000-4000-8000-0000000000f1';  -- service
  u_admin uuid := '46460000-0000-4000-8000-0000000000c1';
  u_mgr   uuid := '46460000-0000-4000-8000-0000000000c2';
  u_wrk   uuid := '46460000-0000-4000-8000-0000000000c3';
  u_car   uuid := '46460000-0000-4000-8000-0000000000c4';
  u_off   uuid := '46460000-0000-4000-8000-0000000000c5';
  u_vic   uuid := '46460000-0000-4000-8000-0000000000c6';  -- users/user_sites write target
  j1 uuid := '46460000-0000-4000-8000-0000000000e1';  -- site A, worker's job
  j2 uuid := '46460000-0000-4000-8000-0000000000e2';  -- site B (admin's job: victim has none, so it can be deleted)
  j3 uuid := '46460000-0000-4000-8000-0000000000e3';  -- site A, soft-deleted
  j4 uuid := '46460000-0000-4000-8000-0000000000e4';  -- site A, price rows removed
begin
  insert into sites (id, name) values (sa, 'scn46 site A'), (sb, 'scn46 site B'), (sd, 'scn46 site D');
  insert into auth.users (id) values
    ('46460000-0000-4000-8000-0000000000b1'), ('46460000-0000-4000-8000-0000000000b2'),
    ('46460000-0000-4000-8000-0000000000b3'), ('46460000-0000-4000-8000-0000000000b4'),
    ('46460000-0000-4000-8000-0000000000b5'), ('46460000-0000-4000-8000-0000000000b6'),
    ('46460000-0000-4000-8000-0000000000b7');  -- b7: spare, for the users insert cell
  insert into users (id, auth_id, name, role, site_id, active) values
    (u_admin, '46460000-0000-4000-8000-0000000000b1', 'scn46 admin',    'admin',   sa,   true),
    (u_mgr,   '46460000-0000-4000-8000-0000000000b2', 'scn46 manager',  'manager', sa,   true),
    (u_wrk,   '46460000-0000-4000-8000-0000000000b3', 'scn46 worker',   'worker',  sa,   true),
    (u_car,   '46460000-0000-4000-8000-0000000000b4', 'scn46 carasso',  'carasso', null, true),
    (u_off,   '46460000-0000-4000-8000-0000000000b5', 'scn46 inactive', 'worker',  sa,   false),
    (u_vic,   '46460000-0000-4000-8000-0000000000b6', 'scn46 victim',   'worker',  sb,   true);
  insert into user_sites (user_id, site_id) values (u_car, sa), (u_vic, sb);

  -- As the admin (services_guard_worker_price zeroes the price for anyone else).
  perform set_config('request.jwt.claims',
    json_build_object('sub', '46460000-0000-4000-8000-0000000000b1')::text, true);
  insert into services (id, name_en, catalog_number, worker_price, active)
    values (sv, 'scn46 service', 'SCN46', 10, false);
  perform set_config('request.jwt.claims', '', true);
  insert into service_client_prices (service_id, unit_price, total_price) values (sv, 100, 117);
  update services set active = true where id = sv;

  -- No JWT: guards treat this as the trusted context. Seed triggers add the
  -- service line and snapshot the client prices.
  insert into jobs (id, site_id, worker_id, plate, vin, service_id, updated_at) values
    (j1, sa, u_wrk, '4646001', 'SCN46ZZZ000000001', sv, now() - interval '2 days'),
    (j2, sb, u_admin, '4646002', 'SCN46ZZZ000000002', sv, now()),
    (j3, sa, u_wrk, '4646003', 'SCN46ZZZ000000003', sv, now()),
    (j4, sa, u_wrk, '4646004', 'SCN46ZZZ000000004', sv, now());
  update jobs set deleted_at = now() where id = j3;
  delete from job_service_client_prices where job_id = j4;
  delete from job_client_prices where job_id = j4;

  update app_settings set value = 'false'::jsonb where key = 'hide_client_prices';
  if not found then raise exception 'hide_client_prices row missing: run 0038'; end if;

  insert into s46_label values
    (sa, 'site A'), (sb, 'site B'), (sd, 'site D'),
    ('46460000-0000-4000-8000-0000000000a4', 'site NEW'),
    (u_admin, 'admin'), (u_mgr, 'manager'), (u_wrk, 'worker'), (u_car, 'carasso'),
    (u_off, 'inactive'), (u_vic, 'victim'), ('46460000-0000-4000-8000-0000000000c7', 'user NEW'),
    (j1, 'J1'), (j2, 'J2'), (j3, 'J3 deleted'), (j4, 'J4');
  insert into s46_who values
    ('anon', null),
    ('worker',   '46460000-0000-4000-8000-0000000000b3'),
    ('manager',  '46460000-0000-4000-8000-0000000000b2'),
    ('admin',    '46460000-0000-4000-8000-0000000000b1'),
    ('carasso',  '46460000-0000-4000-8000-0000000000b4'),
    ('inactive', '46460000-0000-4000-8000-0000000000b5');
end $$;

-- One cell: impersonate `p_who`, run `p_q` (returns one text), record the
-- result, roll the cell back (role, claims and writes).
create function pg_temp.s46_cell(p_who text, p_tbl text, p_op text, p_q text) returns void
language plpgsql as $$
declare
  v_sub uuid := (select sub from s46_who where who = p_who);
  v_res text;
  v_det text;
begin
  begin
    perform set_config('request.jwt.claims',
      case when p_who = 'anon' then '{"role":"anon"}'
           else json_build_object('sub', v_sub, 'role', 'authenticated')::text end, true);
    perform set_config('request.jwt.claim.sub', coalesce(v_sub::text, ''), true);
    perform set_config('role', case when p_who = 'anon' then 'anon' else 'authenticated' end, true);
    execute p_q into v_res;
    raise exception using errcode = 'P0001', message = 's46 cell done', detail = coalesce(v_res, '');
  exception when others then
    get stacked diagnostics v_det = pg_exception_detail;
    if sqlstate = 'P0001' and sqlerrm = 's46 cell done' then
      v_res := v_det;
    else
      v_res := 'ERR ' || sqlstate || ' ' || sqlerrm;
    end if;
  end;
  insert into s46_out (who, tbl, op, result) values (p_who, p_tbl, p_op, v_res);
end $$;

-- Labels of the rows a query (or a DML ... RETURNING) yields: "<count>: a,b,c".
-- A CTE, because a data-modifying statement can't be a subquery.
create function pg_temp.s46_rows(p_ids text) returns text language sql as $$
  select format('with r(id) as (%s) select count(*) || '': '' || coalesce(string_agg(l.label, '','' order by l.label), '''') '
                'from r left join s46_label l on l.id = r.id', p_ids)
$$;

do $$
declare
  w text;
  sa text := '''46460000-0000-4000-8000-0000000000a1''';
  sb text := '''46460000-0000-4000-8000-0000000000a2''';
  sd text := '''46460000-0000-4000-8000-0000000000a3''';
  vic text := '''46460000-0000-4000-8000-0000000000c6''';
  sv text := '''46460000-0000-4000-8000-0000000000f1''';
  j1 text := '''46460000-0000-4000-8000-0000000000e1''';
  j4 text := '''46460000-0000-4000-8000-0000000000e4''';
  fixture_jobs text := '(select id from s46_label where label like ''J%'')';
begin
  foreach w in array array['anon', 'worker', 'manager', 'admin', 'carasso', 'inactive'] loop
    -- sites
    perform pg_temp.s46_cell(w, 'sites', 'select', pg_temp.s46_rows(
      'select id from sites where id in (select id from s46_label where label like ''site%'')'));
    perform pg_temp.s46_cell(w, 'sites', 'insert', pg_temp.s46_rows(
      'insert into sites (id, name) values (''46460000-0000-4000-8000-0000000000a4'', ''scn46 site NEW'') returning id'));
    perform pg_temp.s46_cell(w, 'sites', 'update', pg_temp.s46_rows(
      'update sites set name = ''scn46 site B2'' where id = ' || sb || ' returning id'));
    perform pg_temp.s46_cell(w, 'sites', 'delete', pg_temp.s46_rows(
      'delete from sites where id = ' || sd || ' returning id'));

    -- users
    perform pg_temp.s46_cell(w, 'users', 'select', pg_temp.s46_rows(
      'select id from users where id in (select id from s46_label)'));
    perform pg_temp.s46_cell(w, 'users', 'insert', pg_temp.s46_rows(
      'insert into users (id, auth_id, name, role, site_id) values (''46460000-0000-4000-8000-0000000000c7'', ''46460000-0000-4000-8000-0000000000b7'', ''scn46 new'', ''worker'', ' || sa || ') returning id'));
    perform pg_temp.s46_cell(w, 'users', 'update', pg_temp.s46_rows(
      'update users set name = ''scn46 victim 2'' where id = ' || vic || ' returning id'));
    perform pg_temp.s46_cell(w, 'users', 'delete', pg_temp.s46_rows(
      'delete from users where id = ' || vic || ' returning id'));

    -- user_sites (label user@site)
    perform pg_temp.s46_cell(w, 'user_sites', 'select',
      'select count(*) || '': '' || coalesce(string_agg(lu.label || ''@'' || ls.label, '','' order by lu.label, ls.label), '''') '
      'from user_sites us join s46_label lu on lu.id = us.user_id join s46_label ls on ls.id = us.site_id');
    perform pg_temp.s46_cell(w, 'user_sites', 'insert', pg_temp.s46_rows(
      'insert into user_sites (user_id, site_id) values (' || vic || ', ' || sa || ') returning site_id'));
    perform pg_temp.s46_cell(w, 'user_sites', 'update', pg_temp.s46_rows(
      'update user_sites set site_id = ' || sd || ' where user_id = ' || vic || ' and site_id = ' || sb || ' returning site_id'));
    perform pg_temp.s46_cell(w, 'user_sites', 'delete', pg_temp.s46_rows(
      'delete from user_sites where user_id = ' || vic || ' and site_id = ' || sb || ' returning site_id'));

    -- job_client_prices
    perform pg_temp.s46_cell(w, 'job_client_prices', 'select', pg_temp.s46_rows(
      'select job_id from job_client_prices where job_id in ' || fixture_jobs));
    perform pg_temp.s46_cell(w, 'job_client_prices', 'insert', pg_temp.s46_rows(
      'insert into job_client_prices (job_id, unit_price, total_price) values (' || j4 || ', 1, 1) returning job_id'));
    perform pg_temp.s46_cell(w, 'job_client_prices', 'update', pg_temp.s46_rows(
      'update job_client_prices set unit_price = 5 where job_id = ' || j1 || ' returning job_id'));
    perform pg_temp.s46_cell(w, 'job_client_prices', 'delete', pg_temp.s46_rows(
      'delete from job_client_prices where job_id = ' || j1 || ' returning job_id'));

    -- job_service_client_prices
    perform pg_temp.s46_cell(w, 'job_service_client_prices', 'select', pg_temp.s46_rows(
      'select job_id from job_service_client_prices where job_id in ' || fixture_jobs));
    perform pg_temp.s46_cell(w, 'job_service_client_prices', 'insert', pg_temp.s46_rows(
      'insert into job_service_client_prices (job_id, service_id, unit_price, total_price) values (' || j4 || ', ' || sv || ', 1, 1) returning job_id'));
    perform pg_temp.s46_cell(w, 'job_service_client_prices', 'upsert', pg_temp.s46_rows(
      'insert into job_service_client_prices (job_id, service_id, unit_price, total_price) values (' || j1 || ', ' || sv || ', 7, 8) '
      'on conflict (job_id, service_id) do update set unit_price = excluded.unit_price, total_price = excluded.total_price returning job_id'));
    perform pg_temp.s46_cell(w, 'job_service_client_prices', 'update', pg_temp.s46_rows(
      'update job_service_client_prices set unit_price = 5 where job_id = ' || j1 || ' returning job_id'));
    perform pg_temp.s46_cell(w, 'job_service_client_prices', 'delete', pg_temp.s46_rows(
      'delete from job_service_client_prices where job_id = ' || j1 || ' returning job_id'));
  end loop;

  -- Hide switch ON: carasso loses prices, admin keeps them.
  update app_settings set value = 'true'::jsonb where key = 'hide_client_prices';
  foreach w in array array['anon', 'worker', 'manager', 'admin', 'carasso', 'inactive'] loop
    perform pg_temp.s46_cell(w, 'job_client_prices', 'select (hide on)', pg_temp.s46_rows(
      'select job_id from job_client_prices where job_id in ' || fixture_jobs));
    perform pg_temp.s46_cell(w, 'job_service_client_prices', 'select (hide on)', pg_temp.s46_rows(
      'select job_id from job_service_client_prices where job_id in ' || fixture_jobs));
    perform pg_temp.s46_cell(w, 'job_service_client_prices', 'upsert (hide on)', pg_temp.s46_rows(
      'insert into job_service_client_prices (job_id, service_id, unit_price, total_price) values (' || j1 || ', ' || sv || ', 7, 8) '
      'on conflict (job_id, service_id) do update set unit_price = excluded.unit_price, total_price = excluded.total_price returning job_id'));
  end loop;
  update app_settings set value = 'false'::jsonb where key = 'hide_client_prices';
end $$;

-- Part A output: diff this between a 0045 and a 0046 database.
select who, tbl, op, result from s46_out order by seq;

-- Part A hard checks (the printed matrix is the full record; these fail the
-- script on the cells that matter most, on 0045 and 0046 alike).
do $$
declare
  bad text;
begin
  -- Admin reads every fixture price row, switch off and on (a bad merge such
  -- as `(admin or carasso) and not hidden` loses them when the switch is on).
  select string_agg(who || ' ' || tbl || ' ' || op || ' = ' || result, '; ') into bad
  from s46_out
  where who = 'admin' and tbl in ('job_client_prices', 'job_service_client_prices')
    and op in ('select', 'select (hide on)') and result <> '3: J1,J2,J3 deleted';
  if bad is not null then raise exception 'scenarios_0046 A: admin price read wrong: %', bad; end if;
  if (select count(*) from s46_out where who = 'admin' and op in ('select', 'select (hide on)')
        and tbl in ('job_client_prices', 'job_service_client_prices')) <> 4 then
    raise exception 'scenarios_0046 A: admin price read cells missing';
  end if;

  -- Viewer: own-site live job only with the switch off, nothing with it on.
  select string_agg(tbl || ' ' || op || ' = ' || result, '; ') into bad
  from s46_out
  where who = 'carasso' and tbl in ('job_client_prices', 'job_service_client_prices')
    and ((op = 'select' and result <> '1: J1') or (op = 'select (hide on)' and result <> '0: '));
  if bad is not null then raise exception 'scenarios_0046 A: viewer price read wrong: %', bad; end if;
  if (select count(*) from s46_out where who = 'carasso' and op in ('select', 'select (hide on)')
        and tbl in ('job_client_prices', 'job_service_client_prices')) <> 4 then
    raise exception 'scenarios_0046 A: viewer price read cells missing';
  end if;

  -- No non-admin write touches a row; every admin write touches exactly one.
  select string_agg(who || ' ' || tbl || ' ' || op || ' = ' || result, '; ') into bad
  from s46_out
  where op not like 'select%'
    and ((who <> 'admin' and result <> '0: ' and result not like 'ERR %')
      or (who = 'admin' and result not like '1: %'));
  if bad is not null then raise exception 'scenarios_0046 A: write cell wrong: %', bad; end if;
  if (select count(*) from s46_out where op not like 'select%') <> 6 * 16 + 6 then  -- 16 write cells per role, plus the hide-on upsert
    raise exception 'scenarios_0046 A: write cells missing (% found)',
      (select count(*) from s46_out where op not like 'select%');
  end if;

  raise notice 'scenarios_0046 part A: hard checks passed';
end $$;

-- ---------------------------------------------------------------- part C
-- Trigger smoke as normal roles. `role` and the JWT switch per step; checks
-- read back as postgres (audit_log etc. are not all visible to the caller).
create function pg_temp.s46_as(p_who text) returns void language sql as $$
  select set_config('request.jwt.claims',
           json_build_object('sub', (select sub from s46_who where who = p_who), 'role', 'authenticated')::text, true),
         set_config('request.jwt.claim.sub', (select sub from s46_who where who = p_who)::text, true),
         set_config('role', 'authenticated', true);
$$;
create function pg_temp.s46_back() returns void language sql as $$
  select set_config('role', 'postgres', true),
         set_config('request.jwt.claims', '', true),
         set_config('request.jwt.claim.sub', '', true);
$$;

do $$
declare
  sa  uuid := '46460000-0000-4000-8000-0000000000a1';
  sv  uuid := '46460000-0000-4000-8000-0000000000f1';
  j1  uuid := '46460000-0000-4000-8000-0000000000e1';
  u_admin uuid := '46460000-0000-4000-8000-0000000000c1';
  u_mgr   uuid := '46460000-0000-4000-8000-0000000000c2';
  u_wrk   uuid := '46460000-0000-4000-8000-0000000000c3';
  s_mgr uuid;
  s_adm uuid;
  s2 uuid;
  j5 uuid;
  ph uuid;
  r  record;
  n  int;
  t  timestamptz;
begin
  -- C1 services guards (services_guard_worker_price, services_require_client_price)
  perform pg_temp.s46_as('manager');
  insert into services (name_en, catalog_number, worker_price, active)
    values ('scn46 C mgr', 'SCN46-C1', 33, false) returning id into s_mgr;
  begin
    insert into services (name_en, catalog_number, active) values ('scn46 C live', 'SCN46-C2', true);
    raise exception 'C1: active service without client prices accepted';
  exception when raise_exception then
    if sqlerrm not like '%needs client prices%' then raise; end if;
  end;
  perform pg_temp.s46_as('admin');
  insert into services (name_en, catalog_number, worker_price, active)
    values ('scn46 C adm', 'SCN46-C3', 33, false) returning id into s_adm;
  insert into services (name_en, catalog_number, worker_price, active)
    values ('scn46 C second', 'SCN46-C4', 5, false) returning id into s2;
  insert into service_client_prices (service_id, unit_price, total_price) values (s2, 50, 58);
  update services set active = true where id = s2;
  perform pg_temp.s46_back();
  if (select worker_price from services where id = s_mgr) <> 0 then
    raise exception 'C1: manager set a worker price (services_guard_worker_price did not fire)';
  end if;
  if (select worker_price from services where id = s_adm) <> 33 then
    raise exception 'C1: admin worker price lost';
  end if;

  -- C2 service_client_prices_keep_active
  perform pg_temp.s46_as('admin');
  begin
    delete from service_client_prices where service_id = s2;
    raise exception 'C2: client prices of an active service deleted';
  exception when raise_exception then
    if sqlerrm not like '%cannot remove the client prices%' then raise; end if;
  end;
  perform pg_temp.s46_back();

  -- C3 worker creates a job: column guard, co-worker guard, duplicate flag,
  --    worker price, seed line, client-price snapshot and sum.
  perform pg_temp.s46_as('worker');
  insert into jobs (site_id, worker_id, plate, vin, service_id, coworker_ids, locked_at)
    values (sa, u_wrk, '4646001', 'SCN46ZZZ000000099', sv, array[u_wrk, u_mgr, u_mgr],
            now() + interval '1 year') returning id into j5;
  perform pg_temp.s46_back();
  select * into r from jobs where id = j5;
  if r.locked_at <> now() + interval '15 minutes' then
    raise exception 'C3: worker set locked_at (jobs_guard_worker_columns did not fire)';
  end if;
  if r.coworker_ids is distinct from array[u_mgr] then
    raise exception 'C3: co-workers not cleaned (jobs_guard_coworkers): %', r.coworker_ids;
  end if;
  if r.duplicate_of_job_id is distinct from j1 then
    raise exception 'C3: duplicate not flagged (jobs_flag_duplicate): %', r.duplicate_of_job_id;
  end if;
  if r.worker_price <> 10 then
    raise exception 'C3: worker price % not stamped (jobs_apply_worker_price/seed/touch)', r.worker_price;
  end if;
  if not exists (select 1 from job_services where job_id = j5 and service_id = sv and worker_price = 10) then
    raise exception 'C3: service line not seeded (jobs_seed_service)';
  end if;
  if not exists (select 1 from job_service_client_prices where job_id = j5 and service_id = sv
                 and unit_price = 100 and total_price = 117) then
    raise exception 'C3: line client price not snapshotted (job_services_snapshot_client_prices)';
  end if;
  if not exists (select 1 from job_client_prices where job_id = j5 and unit_price = 100 and total_price = 117) then
    raise exception 'C3: job client price not summed (job_service_client_prices_sum)';
  end if;

  -- C4 manager edits the job: date guard, audit, updated_at.
  perform pg_temp.s46_as('manager');
  begin
    update jobs set created_at = now() + interval '1 day' where id = j5;
    raise exception 'C4: future job date accepted';
  exception when sqlstate '22023' then null;
  end;
  update jobs set created_at = now() - interval '1 day', brand = 'scn46 brand' where id = j5;
  perform pg_temp.s46_back();
  if not exists (select 1 from audit_log where job_id = j5 and user_id = u_mgr and action = 'update'
                 and changes ? 'brand' and changes ? 'created_at') then
    raise exception 'C4: job edit not audited (jobs_audit)';
  end if;
  perform pg_temp.s46_as('manager');
  update jobs set brand = 'scn46 brand 2' where id = j1;  -- j1 updated_at was 2 days ago
  perform pg_temp.s46_back();
  if (select updated_at from jobs where id = j1) <> now() then
    raise exception 'C4: jobs.updated_at not bumped (set_updated_at)';
  end if;

  -- C5 admin adds and removes service lines: guard, touch, snapshot, audit, keep-one.
  perform pg_temp.s46_as('admin');
  insert into job_services (job_id, service_id, worker_price) values (j5, s2, 999);
  perform pg_temp.s46_back();
  if not exists (select 1 from job_services where job_id = j5 and service_id = s2 and worker_price = 5) then
    raise exception 'C5: line worker price not taken from the service (job_services_guard)';
  end if;
  if (select worker_price from jobs where id = j5) <> 15 then
    raise exception 'C5: job worker price not re-summed (job_services_touch_job)';
  end if;
  if (select total_price from job_client_prices where job_id = j5) <> 175 then
    raise exception 'C5: job client total not re-summed: %', (select total_price from job_client_prices where job_id = j5);
  end if;
  if not exists (select 1 from audit_log where job_id = j5 and user_id = u_admin and changes ? 'service_id') then
    raise exception 'C5: line add not audited (job_services_audit)';
  end if;
  perform pg_temp.s46_as('admin');
  delete from job_services where job_id = j5 and service_id = s2;
  begin
    delete from job_services where job_id = j5 and service_id = sv;
    raise exception 'C5: last service line deleted';
  exception when check_violation then
    if sqlerrm not like '%at least one service%' then raise; end if;
  end;
  perform pg_temp.s46_back();
  if (select worker_price from jobs where id = j5) <> 10 then
    raise exception 'C5: job worker price not re-summed after line delete';
  end if;

  -- C6 admin edits a line client price: audit, sum, updated_at.
  perform pg_temp.s46_as('admin');
  update job_service_client_prices set unit_price = 80, total_price = 90 where job_id = j5 and service_id = sv;
  perform pg_temp.s46_back();
  if not exists (select 1 from audit_log where job_id = j5 and user_id = u_admin
                 and action = 'client_price_update') then
    raise exception 'C6: client price edit not audited (job_service_client_prices_audit)';
  end if;
  if (select total_price from job_client_prices where job_id = j5) <> 90 then
    raise exception 'C6: job client total not re-summed after price edit';
  end if;

  -- C7 manager billing: audit, updated_at.
  insert into job_billing (job_id, billing_code, updated_at) values (j5, 'B0', now() - interval '1 day');
  perform pg_temp.s46_as('manager');
  update job_billing set billing_code = 'B1' where job_id = j5;
  perform pg_temp.s46_back();
  if (select updated_at from job_billing where job_id = j5) <> now() then
    raise exception 'C7: job_billing.updated_at not bumped (set_updated_at)';
  end if;
  if not exists (select 1 from audit_log where job_id = j5 and user_id = u_mgr and changes ? 'billing_code') then
    raise exception 'C7: billing edit not audited (job_billing_audit)';
  end if;

  -- C8 manager photos: video expiry stamp, update guard, audit.
  perform pg_temp.s46_as('manager');
  insert into photos (job_id, kind, r2_key, expires_at)
    values (j5, 'video', 'scn46/video-a', now() + interval '1 day') returning id into ph;
  perform pg_temp.s46_back();
  if (select expires_at from photos where id = ph) <> now() + interval '60 days' then
    raise exception 'C8: video expiry not stamped (photos_stamp_video_expiry)';
  end if;
  perform pg_temp.s46_as('manager');
  update photos set r2_key = 'scn46/video-b', kind = 'plate' where id = ph;
  perform pg_temp.s46_back();
  select * into r from photos where id = ph;
  if r.r2_key <> 'scn46/video-a' or r.kind <> 'video' then
    raise exception 'C8: photo key/kind changed (photos_guard_update)';
  end if;
  select count(*) into n from audit_log where job_id = j5 and user_id = u_mgr
    and action in ('media_add', 'media_replace');
  if n <> 2 then
    raise exception 'C8: photo add/replace audited % times, expected 2 (photos_audit)', n;
  end if;

  raise notice 'scenarios_0046 part C: all trigger paths passed';
end $$;

rollback;
