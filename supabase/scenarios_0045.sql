-- Behaviour scenarios for 0045 (crew in lookup_vehicle).
-- MANUAL script, for a local or branch database ONLY — never production:
-- it creates fixture users and jobs and impersonates users. Everything runs
-- in one transaction that ends in ROLLBACK, so nothing is kept. Each check
-- raises on failure; reaching the final notice means every scenario passed.
--
-- Self-contained: it creates its own site, auth accounts, users (worker,
-- two co-workers, a blank-named worker, a manager, a Carasso user, a worker
-- deactivated after their job, a deactivated caller) and jobs.
-- Run as the SQL-editor (postgres) user, which owns `jobs`: fixtures are
-- written in that trusted context, then each block switches to
-- `authenticated` with a JWT `sub`. The dangling co-worker case briefly
-- disables jobs_guard_coworkers inside the transaction (an ACCESS EXCLUSIVE
-- lock on jobs until the ROLLBACK, so run it on a quiet copy).
--
-- Fixture VINs start with Q45X (Q never appears in a real VIN); assertions
-- only look at those rows.

begin;

-- ---------------------------------------------------------------- fixtures
do $$
declare
  s  uuid;
  a_w uuid := gen_random_uuid();  -- auth ids
  a_c1 uuid := gen_random_uuid();
  a_c2 uuid := gen_random_uuid();
  a_b uuid := gen_random_uuid();
  a_m uuid := gen_random_uuid();
  a_k uuid := gen_random_uuid();
  a_g uuid := gen_random_uuid();
  a_x uuid := gen_random_uuid();
  w  uuid;
  g  uuid;
  c1 uuid;
  c2 uuid;
  b  uuid;
  m  uuid;
  sv uuid;
begin
  insert into sites (name) values ('Scenario 0045 site') returning id into s;
  -- A live service (the on-behalf insert below goes through the RLS path,
  -- which needs one); a service must have client prices before it is active.
  insert into services (name_en, catalog_number, active) values ('Scenario 0045 service', 'S45-FIXTURE', false) returning id into sv;
  insert into service_client_prices (service_id, unit_price, total_price) values (sv, 0, 0);
  update services set active = true where id = sv;
  insert into auth.users (id) values (a_w), (a_c1), (a_c2), (a_b), (a_m), (a_k), (a_g), (a_x);

  insert into users (auth_id, name, role, site_id) values (a_w,  'Zed Fixture Worker',  'worker',  s) returning id into w;
  insert into users (auth_id, name, role, site_id) values (a_c1, 'Ann Fixture',         'worker',  s) returning id into c1;
  insert into users (auth_id, name, role, site_id) values (a_c2, 'Bob Fixture',         'worker',  s) returning id into c2;
  insert into users (auth_id, name, role, site_id) values (a_b,  '   ',                 'worker',  s) returning id into b;
  insert into users (auth_id, name, role, site_id) values (a_m,  'Max Fixture Manager', 'manager', s) returning id into m;
  insert into users (auth_id, name, role, site_id) values (a_k,  'Kay Fixture Carasso', 'carasso', null);
  insert into users (auth_id, name, role, site_id) values (a_g,  'Gus Fixture Gone',    'worker',  s) returning id into g;
  -- A deactivated staff caller: never gets past the guard.
  insert into users (auth_id, name, role, site_id, active) values (a_x, 'Xen Fixture Off', 'worker', s, false);

  -- Worker + two co-workers; Bob is deactivated afterwards (the guard only
  -- checks newly added co-workers, so the job keeps him).
  insert into jobs (site_id, worker_id, plate, vin, brand, coworker_ids)
    values (s, w, null, 'Q45XCREW000000001', 'Fixture', array[c1, c2]);
  update users set active = false where id = c2;

  -- Labelled job: owned by the manager, shown under the label.
  insert into jobs (site_id, worker_id, plate, vin, brand, worker_label)
    values (s, m, null, 'Q45XLABEL00000002', 'Fixture', 'Fixture Label');

  -- Labelled job with a co-worker: the label first, then the co-worker.
  insert into jobs (site_id, worker_id, plate, vin, brand, worker_label, coworker_ids)
    values (s, m, null, 'Q45XLBLCREW000008', 'Fixture', 'Fixture Label', array[c1]);

  -- The main worker is deactivated after the job: the job still names them.
  insert into jobs (site_id, worker_id, plate, vin, brand)
    values (s, g, null, 'Q45XGONE000000009', 'Fixture');
  update users set active = false where id = g;

  -- Hide worker names (0027 app_settings, Carasso-only switch) is ON for
  -- every check below: lookup must still return names.
  update app_settings set value = 'true'::jsonb where key = 'hide_worker_names';
  if not found then raise exception 'hide_worker_names setting row missing'; end if;

  -- Worker alone.
  insert into jobs (site_id, worker_id, plate, vin, brand)
    values (s, w, '45011234', 'Q45XSOLO000000005', 'Fixture');

  -- A blank-named co-worker drops out of the list.
  insert into jobs (site_id, worker_id, plate, vin, brand, coworker_ids)
    values (s, w, null, 'Q45XBLANK00000006', 'Fixture', array[b]);

  -- Nobody named (blank-named worker, no co-workers): crew is NULL.
  insert into jobs (site_id, worker_id, plate, vin, brand)
    values (s, b, null, 'Q45XNOBODY0000007', 'Fixture');

  -- A co-worker id with no users row (cannot be created through the guard;
  -- could exist from data before it). Skipped, not an error.
  alter table jobs disable trigger jobs_guard_coworkers;
  insert into jobs (site_id, worker_id, plate, vin, brand, coworker_ids)
    values (s, w, null, 'Q45XDANGLE0000004', 'Fixture', array[gen_random_uuid()]);
  alter table jobs enable trigger jobs_guard_coworkers;

  perform set_config('s45.w', a_w::text, true);
  perform set_config('s45.m', a_m::text, true);
  perform set_config('s45.k', a_k::text, true);
  perform set_config('s45.x', a_x::text, true);
  perform set_config('s45.site', s::text, true);
  perform set_config('s45.wid', w::text, true);
  perform set_config('s45.svc', sv::text, true);
end $$;

-- ---------------------------------------------------------------- on behalf
-- The manager submits a job FOR the worker (0040), through RLS as the manager.
select set_config('request.jwt.claims',
                  json_build_object('sub', current_setting('s45.m'), 'role', 'authenticated')::text, true);
select set_config('request.jwt.claim.sub', current_setting('s45.m'), true);
set local role authenticated;
insert into jobs (site_id, worker_id, plate, vin, brand, service_id)
  values (current_setting('s45.site')::uuid, current_setting('s45.wid')::uuid, null, 'Q45XBEHALF0000003', 'Fixture',
          current_setting('s45.svc')::uuid);
reset role;
do $$
begin
  if not exists (select 1 from audit_log a join jobs j on j.id = a.job_id
                 where j.vin = 'Q45XBEHALF0000003' and a.action = 'create_on_behalf') then
    raise exception 'on-behalf fixture was not recorded as on behalf';
  end if;
end $$;

-- ---------------------------------------------------------------- as the worker
select set_config('request.jwt.claims',
                  json_build_object('sub', current_setting('s45.w'), 'role', 'authenticated')::text, true);
select set_config('request.jwt.claim.sub', current_setting('s45.w'), true);
set local role authenticated;

create function pg_temp.crew_of(v text) returns text language sql as $$
  select r.crew from lookup_vehicle(v) r where r.vin = v $$;
create function pg_temp.total(q text) returns int language sql as $$
  select count(*)::int from lookup_vehicle(q) $$;

do $$
declare
  c text;
  parts text[];
begin
  -- Worker first, then both co-workers (stored order, so membership only);
  -- the deactivated one still shows.
  c := pg_temp.crew_of('Q45XCREW000000001');
  parts := string_to_array(c, ', ');
  if parts[1] is distinct from 'Zed Fixture Worker'
     or cardinality(parts) <> 3
     or not ('Ann Fixture' = any (parts))
     or not ('Bob Fixture' = any (parts)) then
    raise exception 'crew with co-workers: got %', c;
  end if;

  -- Label, never the manager who owns the row.
  c := pg_temp.crew_of('Q45XLABEL00000002');
  if c is distinct from 'Fixture Label' then raise exception 'labelled job: got %', c; end if;

  -- Label first, then the co-worker; never the manager.
  c := pg_temp.crew_of('Q45XLBLCREW000008');
  if c is distinct from 'Fixture Label, Ann Fixture' then raise exception 'labelled job with co-worker: got %', c; end if;

  -- Deactivated main worker still shows.
  c := pg_temp.crew_of('Q45XGONE000000009');
  if c is distinct from 'Gus Fixture Gone' then raise exception 'deactivated main worker: got %', c; end if;

  -- On behalf: the worker, never the submitting manager.
  c := pg_temp.crew_of('Q45XBEHALF0000003');
  if c is distinct from 'Zed Fixture Worker' then raise exception 'on-behalf job: got %', c; end if;

  -- Dangling co-worker id skipped.
  c := pg_temp.crew_of('Q45XDANGLE0000004');
  if c is distinct from 'Zed Fixture Worker' then raise exception 'dangling co-worker: got %', c; end if;

  -- No co-workers: only the worker.
  c := pg_temp.crew_of('Q45XSOLO000000005');
  if c is distinct from 'Zed Fixture Worker' then raise exception 'solo job: got %', c; end if;

  -- Blank-named co-worker drops out.
  c := pg_temp.crew_of('Q45XBLANK00000006');
  if c is distinct from 'Zed Fixture Worker' then raise exception 'blank co-worker: got %', c; end if;

  -- Nobody named: NULL, not ''.
  if exists (select 1 from lookup_vehicle('Q45XNOBODY0000007') r
             where r.vin = 'Q45XNOBODY0000007' and r.crew is not null) then
    raise exception 'nobody named: crew should be NULL';
  end if;
  if pg_temp.total('Q45XNOBODY0000007') <> 1 then raise exception 'nobody-named job missing'; end if;

  -- Digits branch carries crew too (plate search).
  if (select r.crew from lookup_vehicle('45011234') r where r.vin = 'Q45XSOLO000000005')
     is distinct from 'Zed Fixture Worker' then
    raise exception 'plate branch: crew missing';
  end if;

  -- Never the manager's own name on any fixture row.
  if exists (select 1 from lookup_vehicle('Q45X') r where r.crew like '%Max Fixture Manager%') then
    raise exception 'manager name leaked';
  end if;
  if pg_temp.total('Q45X') <> 9 then raise exception 'Q45X: expected 9 fixture rows, got %', pg_temp.total('Q45X'); end if;

  -- 0037 behaviours unchanged.
  if pg_temp.total('Q45') <> 0 then raise exception '<4 chars'; end if;
  if pg_temp.total(repeat(' ', 61) || 'Q45X') <> 0 then raise exception '>64 raw chars'; end if;
  if pg_temp.total('%') <> 0 or pg_temp.total('____') <> 0 then raise exception 'metacharacters widened the match'; end if;
  -- As wildcards these would match Q45XCREW...; as stripped data they don't.
  if pg_temp.total('Q45%CREW') <> 0 then raise exception '%% acted as a wildcard'; end if;
  if pg_temp.total('Q45_CREW') <> 0 then raise exception '_ acted as a wildcard'; end if;
end $$;

-- ---------------------------------------------------------------- not staff
reset role;
select set_config('request.jwt.claims',
                  json_build_object('sub', current_setting('s45.k'), 'role', 'authenticated')::text, true);
select set_config('request.jwt.claim.sub', current_setting('s45.k'), true);
set local role authenticated;
do $$
begin
  perform lookup_vehicle('Q45XCREW');
  raise exception 'carasso was not refused';
exception when raise_exception then
  if sqlerrm <> 'forbidden' then raise; end if;
end $$;

-- A deactivated worker is not staff any more.
reset role;
select set_config('request.jwt.claims',
                  json_build_object('sub', current_setting('s45.x'), 'role', 'authenticated')::text, true);
select set_config('request.jwt.claim.sub', current_setting('s45.x'), true);
set local role authenticated;
do $$
begin
  perform lookup_vehicle('Q45XCREW');
  raise exception 'deactivated worker was not refused';
exception when raise_exception then
  if sqlerrm <> 'forbidden' then raise; end if;
end $$;

-- anon has no EXECUTE at all.
reset role;
set local role anon;
do $$
begin
  perform lookup_vehicle('Q45XCREW');
  raise exception 'anon could execute lookup_vehicle';
exception when insufficient_privilege then
  null;
end $$;

reset role;
do $$ begin raise notice 'scenarios_0045: all scenarios passed'; end $$;

rollback;
