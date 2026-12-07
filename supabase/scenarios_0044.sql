-- Behaviour scenarios for 0044 (meal-voucher roster and monthly counts).
-- MANUAL script, for a local or branch database ONLY — never production:
-- it inserts a fixture site, roster names and counts, and impersonates users.
-- Everything runs in one transaction that ends in ROLLBACK, so nothing is
-- kept. Each check raises on failure; reaching the final notice means every
-- scenario passed.
--
-- Needs: one active admin; one active manager with a site; one active worker;
-- one active 'carasso' (viewer). Run as the SQL-editor (postgres) user:
-- fixtures are written in that trusted context, then each block switches to
-- `authenticated` with that user's JWT `sub`.
--
-- Bad characters are built with chr(): with standard_conforming_strings on,
-- '\u00A0' in a plain literal is six ASCII characters, not a NBSP.

begin;

-- ---------------------------------------------------------------- fixtures
do $$
declare
  a  users;
  m  users;
  w  users;
  c  users;
  s_b  uuid;  -- another site, not the manager's
  r_b  uuid;  -- a name on it
  cur  date := date_trunc('month', now() at time zone 'Asia/Jerusalem')::date;
begin
  select * into a from users where role = 'admin' and active order by created_at limit 1;
  select * into m from users where role = 'manager' and active and site_id is not null order by created_at limit 1;
  select * into w from users where role = 'worker' and active order by created_at limit 1;
  select * into c from users where role = 'carasso' and active order by created_at limit 1;
  if a.id is null or m.id is null or w.id is null or c.id is null then
    raise exception 'scenarios_0044 missing fixtures: admin=% manager_with_site=% worker=% carasso=%',
      a.id is not null, m.id is not null, w.id is not null, c.id is not null;
  end if;

  insert into sites (name) values ('scn0044 B ' || gen_random_uuid()) returning id into s_b;
  insert into meal_roster (site_id, name) values (s_b, 'scn44 B name') returning id into r_b;
  insert into meal_counts (roster_id, month, count) values (r_b, cur, 7);

  -- No JWT here: written by the trusted context, so no audit rows.
  if exists (select 1 from meal_audit where roster_id = r_b) then
    raise exception 'audit row written for a no-JWT (SQL editor) change';
  end if;

  perform set_config('s44.admin', a.auth_id::text, true);
  perform set_config('s44.manager', m.auth_id::text, true);
  perform set_config('s44.worker', w.auth_id::text, true);
  perform set_config('s44.carasso', c.auth_id::text, true);
  perform set_config('s44.admin_id', a.id::text, true);
  perform set_config('s44.manager_id', m.id::text, true);
  perform set_config('s44.site_a', m.site_id::text, true);
  perform set_config('s44.site_b', s_b::text, true);
  perform set_config('s44.r_b', r_b::text, true);
  perform set_config('s44.cur', cur::text, true);
end $$;

set local role authenticated;

-- ---------------------------------------------------------------- manager, own site A
select set_config('request.jwt.claims',
                  json_build_object('sub', current_setting('s44.manager'), 'role', 'authenticated')::text, true);
select set_config('request.jwt.claim.sub', current_setting('s44.manager'), true);

do $$
declare
  site_a uuid := current_setting('s44.site_a')::uuid;
  site_b uuid := current_setting('s44.site_b')::uuid;
  r_b    uuid := current_setting('s44.r_b')::uuid;
  cur    date := current_setting('s44.cur')::date;
  old_m  date := (current_setting('s44.cur')::date - interval '1 year')::date;
  r1 uuid;  -- Иван, renamed
  r2 uuid;  -- Петр, deleted then re-added
  r2b uuid;
  r3 uuid;  -- Олег, deleted, un-delete refused
  r4 uuid;  -- deleted with a backdated time
  v  int;
  n  int;
  bad text;
begin
  -- AC-1: add, rename.
  insert into meal_roster (site_id, name) values (site_a, 'scn44 Иван') returning id into r1;
  insert into meal_roster (site_id, name) values (site_a, 'scn44 Петр') returning id into r2;
  insert into meal_roster (site_id, name) values (site_a, 'scn44 Олег') returning id into r3;
  update meal_roster set name = 'scn44 Иван К' where id = r1;
  get diagnostics n = row_count;
  if n <> 1 then raise exception 'manager could not rename (% rows)', n; end if;
  update meal_roster set name = 'scn44 Иван' where id = r1;

  -- AC-6: duplicate live name, case-insensitive (Cyrillic too).
  begin
    insert into meal_roster (site_id, name) values (site_a, 'scn44 иван');
    raise exception 'LEAK: duplicate live name accepted (case-insensitive)';
  exception when unique_violation then null;
  end;
  begin
    insert into meal_roster (site_id, name) values (site_a, 'SCN44 ИВАН');
    raise exception 'LEAK: duplicate live name accepted (upper case)';
  exception when unique_violation then null;
  end;

  -- AC-6: name length and characters.
  foreach bad in array array[
    '', repeat('a', 61), ' scn44 x', 'scn44 x ', chr(160) || 'scn44 x', 'scn44 x' || chr(160),
    'scn44 ' || chr(8207) || 'x', 'scn44' || chr(9) || 'x', chr(12288) || 'scn44 x'
  ] loop
    begin
      insert into meal_roster (site_id, name) values (site_a, bad);
      raise exception 'LEAK: bad name accepted: %', to_jsonb(bad);
    exception when check_violation then null;
    end;
  end loop;
  insert into meal_roster (site_id, name) values (site_a, repeat('я', 60));  -- 60 is fine

  -- AC-3/AC-4: current and past months save; upsert re-sends the key.
  insert into meal_counts (roster_id, month, count) values (r1, cur, 3);
  insert into meal_counts (roster_id, month, count) values (r1, cur, 4)
    on conflict (roster_id, month) do update set count = excluded.count;
  select count into v from meal_counts where roster_id = r1 and month = cur;
  if v is distinct from 4 then raise exception 'upsert did not save (%)', v; end if;
  insert into meal_counts (roster_id, month, count) values (r1, old_m, 2);
  update meal_counts set count = 12 where roster_id = r1 and month = old_m;
  get diagnostics n = row_count;
  if n <> 1 then raise exception 'manager could not correct a past month (% rows)', n; end if;
  insert into meal_counts (roster_id, month, count) values (r2, old_m, 5);

  -- AC-4/AC-14: next month (Israel time) refused.
  begin
    insert into meal_counts (roster_id, month, count) values (r1, (cur + interval '1 month')::date, 1);
    raise exception 'LEAK: future month accepted';
  exception when invalid_parameter_value then null;
  end;

  -- Month must be the 1st; count 0..999.
  begin
    insert into meal_counts (roster_id, month, count) values (r1, (old_m + 14), 1);
    raise exception 'LEAK: non-1st month accepted';
  exception when check_violation then null;
  end;
  begin
    insert into meal_counts (roster_id, month, count) values (r3, cur, -1);
    raise exception 'LEAK: count -1 accepted';
  exception when check_violation then null;
  end;
  begin
    insert into meal_counts (roster_id, month, count) values (r3, cur, 1000);
    raise exception 'LEAK: count 1000 accepted';
  exception when check_violation then null;
  end;
  insert into meal_counts (roster_id, month, count) values (r3, cur, 999);
  insert into meal_counts (roster_id, month, count) values (r3, old_m, 0);

  -- AC-16: a count's key never changes; a roster entry's site never changes.
  begin
    update meal_counts set month = (old_m - interval '1 month')::date where roster_id = r1 and month = old_m;
    raise exception 'LEAK: count month changed';
  exception when invalid_parameter_value then null;
  end;
  begin
    update meal_counts set roster_id = r3 where roster_id = r1 and month = cur;
    raise exception 'LEAK: count roster_id changed';
  exception when invalid_parameter_value then null;
  end;
  begin
    update meal_roster set site_id = site_b where id = r1;
    raise exception 'LEAK: roster site_id changed';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into meal_roster (site_id, name, deleted_at) values (site_a, 'scn44 pre-deleted', now());
    raise exception 'LEAK: deleted_at written on insert';
  exception when insufficient_privilege then null;
  end;

  -- AC-12: no hard delete.
  begin
    delete from meal_counts where roster_id = r1;
    raise exception 'LEAK: hard delete on meal_counts';
  exception when insufficient_privilege then null;
  end;
  begin
    delete from meal_roster where id = r1;
    raise exception 'LEAK: hard delete on meal_roster';
  exception when insufficient_privilege then null;
  end;

  -- AC-13: soft delete, re-add as a fresh entry; old counts stay on the old id.
  update meal_roster set deleted_at = now() where id = r2;
  get diagnostics n = row_count;
  if n <> 1 then raise exception 'manager could not delete a name (% rows)', n; end if;
  insert into meal_roster (site_id, name) values (site_a, 'scn44 петр') returning id into r2b;
  if r2b = r2 then raise exception 're-add reused the old id'; end if;
  select count into v from meal_counts where roster_id = r2 and month = old_m;
  if v is distinct from 5 then raise exception 'deleted name lost its past count (%)', v; end if;
  if exists (select 1 from meal_counts where roster_id = r2b) then
    raise exception 're-added name inherited counts';
  end if;

  -- AC-13: un-delete refused by the guard (no live duplicate in the way).
  update meal_roster set deleted_at = now() where id = r3;
  begin
    update meal_roster set deleted_at = null where id = r3;
    raise exception 'LEAK: un-delete accepted';
  exception when invalid_parameter_value then null;
  end;

  -- The delete time is the server's: a backdated deleted_at is stamped now().
  insert into meal_roster (site_id, name) values (site_a, 'scn44 backdated') returning id into r4;
  update meal_roster set deleted_at = now() - interval '30 days' where id = r4;
  if (select deleted_at from meal_roster where id = r4) is distinct from now() then
    raise exception 'LEAK: backdated deleted_at kept (%)', (select deleted_at from meal_roster where id = r4);
  end if;
  -- Once deleted, the time never changes.
  begin
    update meal_roster set deleted_at = now() - interval '1 day' where id = r3;
    raise exception 'LEAK: deleted_at re-timed';
  exception when invalid_parameter_value then null;
  end;

  -- AC-2: site B invisible and refused.
  if exists (select 1 from meal_roster where site_id = site_b) then
    raise exception 'LEAK: manager reads another site''s roster';
  end if;
  if exists (select 1 from meal_counts where roster_id = r_b) then
    raise exception 'LEAK: manager reads another site''s counts';
  end if;
  begin
    insert into meal_roster (site_id, name) values (site_b, 'scn44 intruder');
    raise exception 'LEAK: manager added a name at another site';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into meal_counts (roster_id, month, count) values (r_b, old_m, 1);
    raise exception 'LEAK: manager wrote a count on another site''s name';
  exception when insufficient_privilege then null;
  end;
  update meal_roster set name = 'scn44 hacked' where id = r_b;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'LEAK: manager renamed another site''s name'; end if;
  update meal_counts set count = 99 where roster_id = r_b;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'LEAK: manager changed another site''s count'; end if;
  -- The upsert the screen sends, aimed at B's existing (r_b, cur) row:
  -- refused with 42501 by RLS (still 7: the admin block audits 7 -> 8).
  begin
    insert into meal_counts (roster_id, month, count) values (r_b, cur, 1)
      on conflict (roster_id, month) do update set count = excluded.count;
    raise exception 'LEAK: manager upserted another site''s count';
  exception when insufficient_privilege then null;
  end;

  -- meal_audit is trigger-written only: no grant to authenticated.
  begin
    insert into meal_audit (site_id, roster_id, month, user_id, action, changes)
    values (site_a, r1, cur, current_setting('s44.manager_id')::uuid, 'meal_count', '{}'::jsonb);
    raise exception 'LEAK: manager wrote meal_audit directly';
  exception when insufficient_privilege then null;
  end;

  -- Moving one of A's names to B through a re-pointed count is the key guard above.
  perform set_config('s44.r1', r1::text, true);
end $$;

-- ---------------------------------------------------------------- manager deactivated, then with no site
-- The same manager, changed in the trusted context (claims cleared first:
-- reset role alone keeps auth.uid()) and restored before the admin block.
-- Both are rolled back with the rest anyway.
reset role;
select set_config('request.jwt.claims', '{}', true);
select set_config('request.jwt.claim.sub', '', true);
update users set active = false where id = current_setting('s44.manager_id')::uuid;

set local role authenticated;
select set_config('request.jwt.claims',
                  json_build_object('sub', current_setting('s44.manager'), 'role', 'authenticated')::text, true);
select set_config('request.jwt.claim.sub', current_setting('s44.manager'), true);

do $$
declare
  n int;
begin
  if exists (select 1 from meal_roster) or exists (select 1 from meal_counts) then
    raise exception 'LEAK: deactivated manager reads meal data';
  end if;
  begin
    insert into meal_roster (site_id, name) values (current_setting('s44.site_a')::uuid, 'scn44 inactive');
    raise exception 'LEAK: deactivated manager added a name';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into meal_counts (roster_id, month, count)
    values (current_setting('s44.r1')::uuid, current_setting('s44.cur')::date, 1);
    raise exception 'LEAK: deactivated manager wrote a count';
  exception when insufficient_privilege then null;
  end;
  update meal_counts set count = 1 where roster_id = current_setting('s44.r1')::uuid;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'LEAK: deactivated manager changed a count'; end if;
end $$;

reset role;
select set_config('request.jwt.claims', '{}', true);
select set_config('request.jwt.claim.sub', '', true);
update users set active = true, site_id = null where id = current_setting('s44.manager_id')::uuid;

set local role authenticated;
select set_config('request.jwt.claims',
                  json_build_object('sub', current_setting('s44.manager'), 'role', 'authenticated')::text, true);
select set_config('request.jwt.claim.sub', current_setting('s44.manager'), true);

do $$
declare
  n int;
begin
  if exists (select 1 from meal_roster) or exists (select 1 from meal_counts) then
    raise exception 'LEAK: manager with no site reads meal data';
  end if;
  begin
    insert into meal_roster (site_id, name) values (current_setting('s44.site_a')::uuid, 'scn44 no site');
    raise exception 'LEAK: manager with no site added a name';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into meal_counts (roster_id, month, count)
    values (current_setting('s44.r1')::uuid, current_setting('s44.cur')::date, 1);
    raise exception 'LEAK: manager with no site wrote a count';
  exception when insufficient_privilege then null;
  end;
  update meal_roster set name = 'scn44 no site' where id = current_setting('s44.r1')::uuid;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'LEAK: manager with no site renamed a name'; end if;
end $$;

reset role;
select set_config('request.jwt.claims', '{}', true);
select set_config('request.jwt.claim.sub', '', true);
update users set site_id = current_setting('s44.site_a')::uuid where id = current_setting('s44.manager_id')::uuid;
set local role authenticated;

-- ---------------------------------------------------------------- admin, any site
select set_config('request.jwt.claims',
                  json_build_object('sub', current_setting('s44.admin'), 'role', 'authenticated')::text, true);
select set_config('request.jwt.claim.sub', current_setting('s44.admin'), true);

do $$
declare
  site_b uuid := current_setting('s44.site_b')::uuid;
  r_b    uuid := current_setting('s44.r_b')::uuid;
  cur    date := current_setting('s44.cur')::date;
  r  uuid;
  n  int;
begin
  if not exists (select 1 from meal_roster where id = r_b) then
    raise exception 'admin cannot read site B''s roster';
  end if;
  if not exists (select 1 from meal_roster where id = current_setting('s44.r1')::uuid) then
    raise exception 'admin cannot read site A''s roster';
  end if;
  insert into meal_roster (site_id, name) values (site_b, 'scn44 admin name') returning id into r;
  insert into meal_counts (roster_id, month, count) values (r, cur, 2);
  update meal_counts set count = 8 where roster_id = r_b and month = cur;
  get diagnostics n = row_count;
  if n <> 1 then raise exception 'admin could not change site B''s count (% rows)', n; end if;
  update meal_roster set name = 'scn44 B renamed' where id = r_b;
  get diagnostics n = row_count;
  if n <> 1 then raise exception 'admin could not rename at site B (% rows)', n; end if;
  begin
    insert into meal_counts (roster_id, month, count) values (r, (cur + interval '1 month')::date, 1);
    raise exception 'LEAK: admin entered a future month';
  exception when invalid_parameter_value then null;
  end;
  begin
    delete from meal_roster where id = r;
    raise exception 'LEAK: admin hard-deleted a name';
  exception when insufficient_privilege then null;
  end;
  begin
    perform 1 from meal_audit limit 1;
    raise exception 'LEAK: admin reads meal_audit through the API';
  exception when insufficient_privilege then null;
  end;
end $$;

-- ---------------------------------------------------------------- worker, carasso: nothing
select set_config('request.jwt.claims',
                  json_build_object('sub', current_setting('s44.worker'), 'role', 'authenticated')::text, true);
select set_config('request.jwt.claim.sub', current_setting('s44.worker'), true);

do $$
declare
  n int;
begin
  if exists (select 1 from meal_roster) or exists (select 1 from meal_counts) then
    raise exception 'LEAK: worker reads meal data';
  end if;
  begin
    insert into meal_roster (site_id, name) values (current_setting('s44.site_a')::uuid, 'scn44 worker');
    raise exception 'LEAK: worker added a name';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into meal_counts (roster_id, month, count)
    values (current_setting('s44.r1')::uuid, current_setting('s44.cur')::date, 1);
    raise exception 'LEAK: worker wrote a count';
  exception when insufficient_privilege then null;
  end;
  update meal_counts set count = 1 where roster_id = current_setting('s44.r1')::uuid;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'LEAK: worker changed a count'; end if;
end $$;

select set_config('request.jwt.claims',
                  json_build_object('sub', current_setting('s44.carasso'), 'role', 'authenticated')::text, true);
select set_config('request.jwt.claim.sub', current_setting('s44.carasso'), true);

do $$
declare
  n int;
begin
  if exists (select 1 from meal_roster) or exists (select 1 from meal_counts) then
    raise exception 'LEAK: carasso reads meal data';
  end if;
  begin
    insert into meal_roster (site_id, name) values (current_setting('s44.site_a')::uuid, 'scn44 carasso');
    raise exception 'LEAK: carasso added a name';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into meal_counts (roster_id, month, count)
    values (current_setting('s44.r1')::uuid, current_setting('s44.cur')::date, 1);
    raise exception 'LEAK: carasso wrote a count';
  exception when insufficient_privilege then null;
  end;
  update meal_roster set name = 'scn44 carasso' where id = current_setting('s44.r1')::uuid;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'LEAK: carasso renamed a name'; end if;
end $$;

-- ---------------------------------------------------------------- anon: no privileges
reset role;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
select set_config('request.jwt.claim.sub', '', true);

do $$
begin
  begin
    perform 1 from meal_roster limit 1;
    raise exception 'LEAK: anon reads meal_roster';
  exception when insufficient_privilege then null;
  end;
  begin
    perform 1 from meal_counts limit 1;
    raise exception 'LEAK: anon reads meal_counts';
  exception when insufficient_privilege then null;
  end;
end $$;

-- ---------------------------------------------------------------- AC-7: audit trail
reset role;

do $$
declare
  me  uuid := current_setting('s44.manager_id')::uuid;
  adm uuid := current_setting('s44.admin_id')::uuid;
  r1  uuid := current_setting('s44.r1')::uuid;
  r_b uuid := current_setting('s44.r_b')::uuid;
begin
  if not exists (select 1 from meal_audit
                 where roster_id = r1 and user_id = me and action = 'meal_name_add'
                   and changes -> 'name' ->> 'to' = 'scn44 Иван') then
    raise exception 'no meal_name_add audit row';
  end if;
  if not exists (select 1 from meal_audit
                 where roster_id = r1 and user_id = me and action = 'meal_name_update'
                   and changes -> 'name' ->> 'from' = 'scn44 Иван'
                   and changes -> 'name' ->> 'to' = 'scn44 Иван К') then
    raise exception 'no meal_name_update audit row with from/to';
  end if;
  if not exists (select 1 from meal_audit a join meal_roster r on r.id = a.roster_id
                 where r.name = 'scn44 Петр' and a.user_id = me and a.action = 'meal_name_delete'
                   and a.changes -> 'deleted_at' -> 'from' = 'null'::jsonb) then
    raise exception 'no meal_name_delete audit row';
  end if;
  if not exists (select 1 from meal_audit
                 where roster_id = r1 and user_id = me and action = 'meal_count'
                   and month = current_setting('s44.cur')::date
                   and changes -> 'count' -> 'from' = '3'::jsonb
                   and changes -> 'count' -> 'to' = '4'::jsonb
                   and site_id = current_setting('s44.site_a')::uuid) then
    raise exception 'no meal_count audit row 3 -> 4 for the manager';
  end if;
  if not exists (select 1 from meal_audit
                 where roster_id = r_b and user_id = adm and action = 'meal_count'
                   and changes -> 'count' -> 'from' = '7'::jsonb
                   and changes -> 'count' -> 'to' = '8'::jsonb) then
    raise exception 'no meal_count audit row 7 -> 8 for the admin';
  end if;
  -- Refused writes (worker, carasso, future month, bad names) leave nothing.
  if exists (select 1 from meal_audit where changes::text like '%scn44 worker%'
                                         or changes::text like '%scn44 carasso%'
                                         or changes::text like '%scn44 intruder%'
                                         or changes::text like '%scn44 inactive%'
                                         or changes::text like '%scn44 no site%') then
    raise exception 'audit row for a refused write';
  end if;

  raise notice 'scenarios_0044: all passed';
end $$;

rollback;
