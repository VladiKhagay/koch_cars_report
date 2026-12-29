-- Read-only check that 0049 (managers/admins may correct a typed worker name)
-- is in place. Paste into the Supabase SQL editor. Every row should read 'ok'.
-- Nothing here writes. Behaviour: supabase/scenarios_0049.sql on a
-- non-production copy. Rows starting 'guard:' were already ok before 0049.

with fn as (
  select p.prosrc, p.prosecdef, p.proconfig from pg_proc p
  where p.oid = 'public.jobs_guard_worker_label()'::regprocedure
)

select 'jobs_guard_worker_label lets an existing label be renamed' as check,
       case when (select prosrc from fn) like '%elsif old.worker_label is null and new.worker_label is not null then%'
            then 'ok' else 'STALE — run 0049' end as status

union all
select 'guard: jobs_guard_worker_label is security definer with search_path',
       case when (select prosecdef and proconfig @> array['search_path=public'] from fn)
            then 'ok' else 'WRONG — re-run 0049' end

union all
select 'guard: jobs_guard_worker_label trigger is on jobs and enabled',
       case when exists (
         select 1 from pg_trigger
         where tgrelid = 'public.jobs'::regclass
           and tgname = 'jobs_guard_worker_label'
           and tgfoid = 'public.jobs_guard_worker_label()'::regprocedure
           and tgenabled = 'O')
            then 'ok' else 'MISSING — run 0040, then 0049' end

union all
select 'guard: jobs_guard_worker_label not executable by anon / authenticated',
       case when not has_function_privilege('anon', 'public.jobs_guard_worker_label()', 'execute')
             and not has_function_privilege('authenticated', 'public.jobs_guard_worker_label()', 'execute')
            then 'ok' else 'WRONG — re-run 0049' end;
