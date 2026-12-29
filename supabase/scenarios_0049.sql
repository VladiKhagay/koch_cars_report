-- Behaviour scenarios for 0049 (managers/admins may correct a typed worker name).
-- MANUAL script, for a local or branch database ONLY — never production: it
-- inserts fixtures and impersonates users inside one transaction that ends in
-- ROLLBACK. Run as the SQL-editor (postgres) user. Raises on failure; the
-- final notice means all passed.

begin;

do $$
declare
  sa uuid := '49490000-0000-4000-8000-0000000000a1';
  sv uuid := '49490000-0000-4000-8000-0000000000f1';
begin
  insert into sites (id, name) values (sa, 'scn49 site');
  insert into auth.users (id) values
    ('49490000-0000-4000-8000-0000000000b1'), ('49490000-0000-4000-8000-0000000000b2'),
    ('49490000-0000-4000-8000-0000000000b3');
  insert into users (id, auth_id, name, role, site_id, active) values
    ('49490000-0000-4000-8000-0000000000c1', '49490000-0000-4000-8000-0000000000b1', 'scn49 admin',   'admin',   sa, true),
    ('49490000-0000-4000-8000-0000000000c2', '49490000-0000-4000-8000-0000000000b2', 'scn49 manager', 'manager', sa, true),
    ('49490000-0000-4000-8000-0000000000c3', '49490000-0000-4000-8000-0000000000b3', 'scn49 worker',  'worker',  sa, true);
  insert into services (id, name_en, catalog_number, worker_price, active)
    values (sv, 'scn49 service', 'SCN49', 10, false);
  -- e1 logged by the admin, e2 by the manager, both under a typed name;
  -- e3 is the worker's own; e4 is a worker-owned labelled job (trusted context only).
  insert into jobs (id, site_id, worker_id, plate, vin, service_id, worker_label) values
    ('49490000-0000-4000-8000-0000000000e1', sa, '49490000-0000-4000-8000-0000000000c1', '4949001', 'SCN49ZZZ000000001', sv, 'Moshe'),
    ('49490000-0000-4000-8000-0000000000e2', sa, '49490000-0000-4000-8000-0000000000c2', '4949002', 'SCN49ZZZ000000002', sv, 'Moshe'),
    ('49490000-0000-4000-8000-0000000000e3', sa, '49490000-0000-4000-8000-0000000000c3', '4949003', 'SCN49ZZZ000000003', sv, null),
    ('49490000-0000-4000-8000-0000000000e4', sa, '49490000-0000-4000-8000-0000000000c3', '4949004', 'SCN49ZZZ000000004', sv, 'Dana');
end $$;

create function pg_temp.act_as(p_auth uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_auth, 'role', 'authenticated')::text, true),
         set_config('request.jwt.claim.sub', p_auth::text, true);
$$;

set local role authenticated;

-- ---------------------------------------------------------------- admin, then manager
do $$
declare
  who record;
  wk  uuid := '49490000-0000-4000-8000-0000000000c3';
  n   int;
begin
  for who in select * from (values
    ('admin',   '49490000-0000-4000-8000-0000000000b1'::uuid, '49490000-0000-4000-8000-0000000000c1'::uuid, '49490000-0000-4000-8000-0000000000e1'::uuid),
    ('manager', '49490000-0000-4000-8000-0000000000b2'::uuid, '49490000-0000-4000-8000-0000000000c2'::uuid, '49490000-0000-4000-8000-0000000000e2'::uuid)
  ) as t(role, auth, id, job)
  loop
    perform pg_temp.act_as(who.auth);

    -- The fix: an existing label is replaced, trimmed and audited.
    update jobs set worker_label = '  Moti ' where id = who.job;
    get diagnostics n = row_count;
    if n <> 1 or (select worker_label from jobs where id = who.job) is distinct from 'Moti' then
      raise exception '%: rename not stored', who.role;
    end if;
    if not exists (select 1 from audit_log
                   where job_id = who.job and user_id = who.id and action = 'update'
                     and changes->'worker_label' = '{"from": "Moshe", "to": "Moti"}'::jsonb) then
      raise exception '%: rename not audited', who.role;
    end if;

    -- Still nobody's pay: the row is under the label, not the submitter.
    if exists (select 1 from job_daily_totals where worker_id = who.id) then
      raise exception 'LEAK: % credited for a renamed job', who.role;
    end if;
    if not exists (select 1 from job_daily_totals where worker_id is null and worker_label = 'Moti') then
      raise exception '%: stats do not follow the new label', who.role;
    end if;

    -- The text rules still hold on update.
    begin
      update jobs set worker_label = E'Mo\u202Eshe' where id = who.job;
      raise exception 'LEAK: % stored a bidi override', who.role;
    exception when check_violation then null;
    end;
    begin
      update jobs set worker_label = repeat('x', 61) where id = who.job;
      raise exception 'LEAK: % stored a 61-character label', who.role;
    exception when check_violation then null;
    end;

    -- A worker's own job never gains a label.
    begin
      update jobs set worker_label = 'Dana' where id = '49490000-0000-4000-8000-0000000000e3';
      raise exception 'LEAK: % added a label to a worker''s job', who.role;
    exception when insufficient_privilege then null;
    end;

    -- Moving the job clears the label, even with a new one in the same write.
    update jobs set worker_id = wk, worker_label = 'Dana' where id = who.job;
    if (select worker_label from jobs where id = who.job) is not null then
      raise exception '%: label survived a reassignment', who.role;
    end if;

    -- ... and the now unlabelled job cannot get it back.
    begin
      update jobs set worker_label = 'Moshe' where id = who.job;
      raise exception 'LEAK: % re-added a cleared label', who.role;
    exception when insufficient_privilege then null;
    end;
  end loop;
end $$;

-- ---------------------------------------------------------------- worker
do $$
declare
  j uuid := '49490000-0000-4000-8000-0000000000e4';
  n int;
begin
  perform pg_temp.act_as('49490000-0000-4000-8000-0000000000b3');
  -- Their window is open, so the write lands, but the label is put back.
  update jobs set worker_label = 'Someone', worker_note = 'scn49' where id = j;
  get diagnostics n = row_count;
  if n <> 1 then raise exception 'worker update touched % rows', n; end if;
  if (select worker_label from jobs_worker_view where id = j) is distinct from 'Dana' then
    raise exception 'LEAK: worker renamed a label';
  end if;
end $$;

reset role;
do $$ begin raise notice 'scenarios_0049: all passed'; end $$;
rollback;
