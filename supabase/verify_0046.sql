-- Read-only check that 0046 (advisor cleanup) is in place. Paste into the
-- Supabase SQL editor. Every row should read 'ok'. Nothing here writes.
--
-- Catalog checks only. For behaviour (same rows and writes for every role,
-- every trigger still fires), run supabase/scenarios_0046.sql on a
-- non-production copy.

with t5(tbl) as (
  values ('sites'), ('users'), ('user_sites'), ('job_client_prices'), ('job_service_client_prices')
),
pol as (
  select p.* from pg_policies p join t5 on t5.tbl = p.tablename where p.schemaname = 'public'
),
trig_fn as (  -- every non-extension trigger function in public (no owner filter: leftovers show up)
  select p.oid, p.proname, p.proowner, p.proacl from pg_proc p
  where p.pronamespace = 'public'::regnamespace and p.prorettype = 'trigger'::regtype
    and not exists (select 1 from pg_depend d where d.classid = 'pg_proc'::regclass
                    and d.objid = p.oid and d.deptype = 'e')
)

-- AC-1 ---------------------------------------------------------------------
select 'AC-1 users_select calls auth.uid() once per query ((select auth.uid()))' as check,
       case when exists (select 1 from pol where tablename = 'users' and policyname = 'users_select'
                         and qual ilike '%( select auth.uid() as uid)%')
             and not exists (select 1 from pol
                             where replace(lower(coalesce(qual, '') || coalesce(with_check, '')),
                                           '( select auth.uid() as uid)', '') like '%auth.uid()%')
            then 'ok' else 'MISSING — a policy on the 5 tables calls auth.uid() per row' end as status

union all
select 'AC-1 no FOR ALL policy on the 5 tables',
       case when not exists (select 1 from pol where cmd = 'ALL')
            then 'ok' else 'MISSING — a FOR ALL policy remains (run 0046)' end

union all
select 'AC-1 at most one permissive policy per table and command',
       case when not exists (
         select 1 from pol
         cross join lateral unnest(case when cmd = 'ALL' then array['SELECT', 'INSERT', 'UPDATE', 'DELETE']
                                        else array[cmd] end) c(cmd2)
         where permissive = 'PERMISSIVE'
         group by tablename, c.cmd2
         having count(*) > 1
       ) then 'ok' else 'MISSING — multiple permissive policies for one command' end

union all
select 'AC-1 writes are admin-only: insert/update/delete trio on each of the 5 tables',
       case when (select count(*) from pol where cmd in ('INSERT', 'UPDATE', 'DELETE')) = 15
             and (select count(distinct tablename) from pol where cmd in ('INSERT', 'UPDATE', 'DELETE')) = 5
             and not exists (
               select 1 from pol where cmd in ('INSERT', 'UPDATE', 'DELETE')
                 and (not ((cmd = 'INSERT' and qual is null and with_check like '%''admin''%')
                        or (cmd = 'UPDATE' and qual like '%''admin''%' and with_check like '%''admin''%')
                        or (cmd = 'DELETE' and with_check is null and qual like '%''admin''%'))
                      or coalesce(qual, '') || coalesce(with_check, '') not like '%role = ''admin''%'
                      or coalesce(qual, '') || coalesce(with_check, '') ilike '% or %'
                      or coalesce(qual, '') || coalesce(with_check, '') ~ '''(manager|worker|carasso)''')
             ) then 'ok' else 'LEAK/MISSING — a write policy is not the admin-only shape' end

union all
select 'AC-1 price SELECT policies admit admin and (carasso with the hide switch)',
       case when (select count(*) from pol
                  where tablename in ('job_client_prices', 'job_service_client_prices')
                    and policyname in ('job_client_prices_carasso', 'job_service_client_prices_carasso')
                    and cmd = 'SELECT'
                    and qual like '%''admin''%' and qual like '%''carasso''%'
                    and qual like '%can_view_job%' and qual like '%hide_client_prices%') = 2
             and (select count(*) from pol
                  where tablename in ('job_client_prices', 'job_service_client_prices') and cmd = 'SELECT') = 2
            then 'ok' else 'MISSING — admin cannot read prices, or viewer switch lost' end

-- AC-3 ---------------------------------------------------------------------
union all
select 'AC-3 trigger functions present (29 at 0045)',
       case when (select count(*) from trig_fn) >= 29 then 'ok'
            else 'CHECK — only ' || (select count(*) from trig_fn) || ' trigger functions found' end

union all
select 'AC-3 no trigger function executable by PUBLIC, anon or authenticated',
       case when not exists (
         select 1 from trig_fn f
         cross join lateral aclexplode(coalesce(f.proacl, acldefault('f', f.proowner))) a
         where a.privilege_type = 'EXECUTE'
           and a.grantee in (0, 'anon'::regrole, 'authenticated'::regrole)
       ) and not exists (
         select 1 from trig_fn f
         where has_function_privilege('anon', f.oid, 'EXECUTE')
            or has_function_privilege('authenticated', f.oid, 'EXECUTE')
       ) then 'ok'
       else 'MISSING — still executable: ' || (
         select string_agg(distinct f.proname, ', ') from trig_fn f
         where has_function_privilege('anon', f.oid, 'EXECUTE')
            or has_function_privilege('authenticated', f.oid, 'EXECUTE')
            or exists (select 1 from aclexplode(coalesce(f.proacl, acldefault('f', f.proowner))) a
                       where a.privilege_type = 'EXECUTE' and a.grantee = 0)) end

union all
select 'AC-3 every user trigger in public is still enabled (34 at 0045)',
       case when not exists (
         select 1 from pg_trigger t join pg_class c on c.oid = t.tgrelid
         where not t.tgisinternal and c.relnamespace = 'public'::regnamespace and t.tgenabled = 'D'
       ) and (select count(*) from pg_trigger t join pg_class c on c.oid = t.tgrelid
              where not t.tgisinternal and c.relnamespace = 'public'::regnamespace) >= 34
       then 'ok' else 'CHECK — a trigger is disabled or missing' end

union all
select 'unchanged: current_app_user() still executable by authenticated',
       case when has_function_privilege('authenticated', 'public.current_app_user()', 'EXECUTE')
            then 'ok' else 'BROKEN — signed-in RLS cannot call current_app_user()' end

-- AC-5 ---------------------------------------------------------------------
union all
select 'AC-5 the 4 functions have search_path=public',
       case when (select count(*) from pg_proc
                  where oid in ('public.set_updated_at()'::regprocedure,
                                'public.photos_stamp_video_expiry()'::regprocedure,
                                'public.photos_guard_update()'::regprocedure,
                                'public.audit_diff(jsonb, jsonb, text[])'::regprocedure)
                    and proconfig @> array['search_path=public']) = 4
            then 'ok' else 'MISSING — a function still has a mutable search_path' end

union all
select 'AC-5 no function in public has a mutable search_path',
       case when not exists (
         select 1 from pg_proc p
         where p.pronamespace = 'public'::regnamespace and p.prokind in ('f', 'p')
           and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%')
           and not exists (select 1 from pg_depend d where d.classid = 'pg_proc'::regclass
                           and d.objid = p.oid and d.deptype = 'e')
       ) then 'ok'
       else 'CHECK — mutable: ' || (
         select string_agg(p.proname, ', ') from pg_proc p
         where p.pronamespace = 'public'::regnamespace and p.prokind in ('f', 'p')
           and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%')
           and not exists (select 1 from pg_depend d where d.classid = 'pg_proc'::regclass
                           and d.objid = p.oid and d.deptype = 'e')) end;
