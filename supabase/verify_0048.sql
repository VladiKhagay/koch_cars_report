-- Read-only check that 0048 (Worker note in the customer-report layout) is in
-- place. Paste into the Supabase SQL editor. Every row should read 'ok'.
-- Nothing here writes. Behaviour: supabase/scenarios_0048.sql on a
-- non-production copy. Rows starting 'guard:' were already ok before 0048.

with fn as (
  select p.* from pg_proc p where p.oid = 'public.update_customer_report_config(jsonb)'::regprocedure
)

select 'save RPC accepts worker_note' as check,
       case when exists (select 1 from fn where prosrc like '%''worker_note''%')
            then 'ok' else 'MISSING — run 0048 before deploying the web' end as status

union all
select 'guard: save RPC never lists worker_price or manager_note',
       case when not exists (select 1 from fn where prosrc like '%''worker_price''%' or prosrc like '%''manager_note''%')
            then 'ok' else 'WRONG — a forbidden key is allowed' end

union all
select 'guard: save RPC is admin-only, security definer, fixed search_path',
       case when exists (select 1 from fn where prosecdef and prosrc like '%u.role = ''admin''%'
                         and proconfig @> array['search_path=public'])
            then 'ok' else 'WRONG — re-run 0048' end

union all
select 'guard: authenticated may execute, anon and PUBLIC may not',
       case when has_function_privilege('authenticated', 'public.update_customer_report_config(jsonb)', 'execute')
             and not has_function_privilege('anon', 'public.update_customer_report_config(jsonb)', 'execute')
            then 'ok' else 'GRANTS WRONG — re-run the grant/revoke in 0048' end

union all
select 'guard: jobs_manager and jobs_carasso return worker_note',
       case when (select count(*) from information_schema.columns
                  where table_schema = 'public' and column_name = 'worker_note'
                    and table_name in ('jobs_manager', 'jobs_carasso')) = 2
            then 'ok' else 'MISSING — the note column would be blank' end;
