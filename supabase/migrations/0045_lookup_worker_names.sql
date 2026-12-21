-- ===========================================================================
-- 0045 — who worked on the car, in the vehicle lookup
--
-- Workers asked to see who did a car before, not only when and where. The
-- product owner decided (final): Car lookup shows the crew of every job,
-- full names, at every site. This REVERSES the "never the worker" rule of
-- 0018/0037; the accepted risk is written up in SECURITY-NOTES §15.
--
-- lookup_vehicle gains one trailing column, `crew`: the credited worker
-- first, then the co-workers, comma-separated. Same rule as jobs_carasso.crew
-- (0040): a labelled job (0040 worker_label) shows the label, never the
-- manager/admin who submitted it; a job submitted on behalf of a worker shows
-- that worker. Names are shown trimmed and blank ones drop out (unlike
-- jobs_carasso.crew, which shows them as stored); a deactivated user still shows (the job
-- was theirs); an id with no users row is skipped. NULL when nobody is named.
-- Co-workers come in the stored order (jobs_guard_coworkers de-duplicates
-- with select distinct), not the order they were picked.
--
-- Still never email, user ids, pay, notes, billing code or price. Everything
-- else is the 0037 body unchanged (staff guard, 64-character raw cap, [A-Z0-9]
-- normalisation, 4..17 characters, escaped LIKE pattern, two branches,
-- deleted_at is null, newest first, at most 100 rows).
--
-- The return type changes, so this is drop + create (create or replace cannot
-- change a function's result columns); the drop also drops the grants, which
-- are re-applied below.
--
-- Base: 0037 (no later migration redefines lookup_vehicle).
--
-- Deploy order: 0045 -> web. Either order works: the old web ignores the
-- extra column, and the new web hides the "Worked by" line when the field is
-- missing. If PostgREST does not return `crew` right after the migration,
-- run: notify pgrst, 'reload schema';
--
-- Rollback: the down below alone (web order does not matter, as above).
--
-- Down-migration (restores the 0037 body and grants):
--   begin;
--   set local lock_timeout = '5s';
--   drop function lookup_vehicle(text);
--   create function lookup_vehicle(p_query text)
--   returns table (
--     created_at timestamptz,
--     site_name  text,
--     plate      text,
--     vin        text,
--     brand      text,
--     service_name_en text,
--     service_name_ru text,
--     service_name_he text
--   )
--   language plpgsql
--   stable
--   security definer
--   set search_path = public, pg_temp
--   as $$
--   declare
--     q   text;
--     pat text;
--   begin
--     if not exists (select 1 from current_app_user() u where u.role in ('worker', 'manager', 'admin')) then
--       raise exception 'forbidden';
--     end if;
--     if length(coalesce(p_query, '')) > 64 then
--       return;
--     end if;
--     q := regexp_replace(upper(coalesce(p_query, '')), '[^A-Z0-9]', '', 'g');
--     if length(q) < 4 or length(q) > 17 then
--       return;
--     end if;
--     pat := '%' || replace(replace(replace(q, '\', '\\'), '%', '\%'), '_', '\_') || '%';
--     if q ~ '^[0-9]+$' then
--       return query
--       select j.created_at, s.name, j.plate, j.vin, j.brand,
--              x.name_en, x.name_ru, x.name_he
--       from jobs j
--       join sites s on s.id = j.site_id
--       left join lateral (
--         select string_agg(sv.name_en, ', ' order by sv.sort_order, sv.id) as name_en,
--                string_agg(coalesce(sv.name_ru, sv.name_en), ', ' order by sv.sort_order, sv.id) as name_ru,
--                string_agg(coalesce(sv.name_he, sv.name_en), ', ' order by sv.sort_order, sv.id) as name_he
--         from job_services js join services sv on sv.id = js.service_id
--         where js.job_id = j.id
--       ) x on true
--       where j.deleted_at is null
--         and (j.plate like pat escape '\' or j.vin ilike pat escape '\')
--       order by j.created_at desc
--       limit 100;
--     else
--       return query
--       select j.created_at, s.name, j.plate, j.vin, j.brand,
--              x.name_en, x.name_ru, x.name_he
--       from jobs j
--       join sites s on s.id = j.site_id
--       left join lateral (
--         select string_agg(sv.name_en, ', ' order by sv.sort_order, sv.id) as name_en,
--                string_agg(coalesce(sv.name_ru, sv.name_en), ', ' order by sv.sort_order, sv.id) as name_ru,
--                string_agg(coalesce(sv.name_he, sv.name_en), ', ' order by sv.sort_order, sv.id) as name_he
--         from job_services js join services sv on sv.id = js.service_id
--         where js.job_id = j.id
--       ) x on true
--       where j.deleted_at is null
--         and j.vin ilike pat escape '\'
--       order by j.created_at desc
--       limit 100;
--     end if;
--   end;
--   $$;
--   revoke all on function lookup_vehicle(text) from public, anon;
--   grant execute on function lookup_vehicle(text) to authenticated;
--   commit;
-- ===========================================================================

begin;
set local lock_timeout = '5s';

drop function lookup_vehicle(text);

create function lookup_vehicle(p_query text)
returns table (
  created_at timestamptz,
  site_name  text,
  plate      text,
  vin        text,
  brand      text,
  service_name_en text,
  service_name_ru text,
  service_name_he text,
  crew       text
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  q   text;
  pat text;
begin
  if not exists (select 1 from current_app_user() u where u.role in ('worker', 'manager', 'admin')) then
    raise exception 'forbidden';
  end if;

  -- Cap before the regex runs, so a pasted megabyte costs nothing.
  if length(coalesce(p_query, '')) > 64 then
    return;
  end if;

  q := regexp_replace(upper(coalesce(p_query, '')), '[^A-Z0-9]', '', 'g');
  if length(q) < 4 or length(q) > 17 then
    return;
  end if;

  -- q is [A-Z0-9] only, so this escape changes nothing today; it is kept so a
  -- wider allowlist later can never turn \, % or _ into a wildcard. The
  -- pattern is a value bound into the query, never SQL text.
  pat := '%' || replace(replace(replace(q, '\', '\\'), '%', '\%'), '_', '\_') || '%';

  -- Two branches rather than one WHERE with a constant-guarded OR: each gets
  -- its own plan, and both can use the trigram indexes (deleted_at is null is
  -- written out so the partial indexes apply).
  -- crew: the jobs_carasso.crew rule (0040), but names trimmed and blank ones
  -- dropped (jobs_carasso.crew shows them as stored). It is
  -- always read as w.crew: a bare `crew` would clash with the OUT column.
  if q ~ '^[0-9]+$' then
    return query
    select j.created_at, s.name, j.plate, j.vin, j.brand,
           x.name_en, x.name_ru, x.name_he, w.crew
    from jobs j
    join sites s on s.id = j.site_id
    left join lateral (
      select string_agg(sv.name_en, ', ' order by sv.sort_order, sv.id) as name_en,
             string_agg(coalesce(sv.name_ru, sv.name_en), ', ' order by sv.sort_order, sv.id) as name_ru,
             string_agg(coalesce(sv.name_he, sv.name_en), ', ' order by sv.sort_order, sv.id) as name_he
      from job_services js join services sv on sv.id = js.service_id
      where js.job_id = j.id
    ) x on true
    left join lateral (
      select string_agg(coalesce(case when c.ord = 1 then j.worker_label end, nullif(btrim(cu.name), '')),
                        ', ' order by c.ord) as crew
      from unnest(array[j.worker_id] || j.coworker_ids) with ordinality as c(person, ord)
      left join users cu on cu.id = c.person
    ) w on true
    where j.deleted_at is null
      and (j.plate like pat escape '\' or j.vin ilike pat escape '\')
    order by j.created_at desc
    limit 100;
  else
    return query
    select j.created_at, s.name, j.plate, j.vin, j.brand,
           x.name_en, x.name_ru, x.name_he, w.crew
    from jobs j
    join sites s on s.id = j.site_id
    left join lateral (
      select string_agg(sv.name_en, ', ' order by sv.sort_order, sv.id) as name_en,
             string_agg(coalesce(sv.name_ru, sv.name_en), ', ' order by sv.sort_order, sv.id) as name_ru,
             string_agg(coalesce(sv.name_he, sv.name_en), ', ' order by sv.sort_order, sv.id) as name_he
      from job_services js join services sv on sv.id = js.service_id
      where js.job_id = j.id
    ) x on true
    left join lateral (
      select string_agg(coalesce(case when c.ord = 1 then j.worker_label end, nullif(btrim(cu.name), '')),
                        ', ' order by c.ord) as crew
      from unnest(array[j.worker_id] || j.coworker_ids) with ordinality as c(person, ord)
      left join users cu on cu.id = c.person
    ) w on true
    where j.deleted_at is null
      and j.vin ilike pat escape '\'
    order by j.created_at desc
    limit 100;
  end if;
end;
$$;

revoke all on function lookup_vehicle(text) from public, anon;
grant execute on function lookup_vehicle(text) to authenticated;

commit;
