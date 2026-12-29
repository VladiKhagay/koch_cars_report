-- Read-only check that 0047 (current_app_user: no PUBLIC / anon EXECUTE) is in
-- place. Paste into the Supabase SQL editor. Every row should read 'ok'.
-- Nothing here writes. Behaviour: supabase/scenarios_0047.sql on a
-- non-production copy. Rows starting 'guard:' were already ok before 0047;
-- they catch a regression (signed-in RLS needs authenticated's EXECUTE).

with fn as (
  select p.oid, p.proowner, p.proacl from pg_proc p
  where p.oid = 'public.current_app_user()'::regprocedure
),
acl as (
  select a.grantee from fn, aclexplode(coalesce(fn.proacl, acldefault('f', fn.proowner))) a
  where a.privilege_type = 'EXECUTE'
)

select 'current_app_user: no EXECUTE for PUBLIC' as check,
       case when not exists (select 1 from acl where grantee = 0)
            then 'ok' else 'MISSING — PUBLIC can execute (run 0047)' end as status

union all
select 'current_app_user: anon cannot execute (direct or via PUBLIC)',
       case when not has_function_privilege('anon', 'public.current_app_user()', 'execute')
            then 'ok' else 'MISSING — anon can execute (run 0047)' end

union all
select 'guard: current_app_user: authenticated has an explicit grant',
       case when exists (select 1 from acl where grantee = 'authenticated'::regrole)
            then 'ok' else 'MISSING — authenticated lost EXECUTE: signed-in RLS breaks' end

union all
select 'guard: current_app_user: service_role has an explicit grant',
       case when exists (select 1 from acl where grantee = 'service_role'::regrole)
            then 'ok' else 'MISSING — service_role lost EXECUTE' end

union all
select 'no function in public is executable by anon',
       case when not exists (
         select 1 from pg_proc p
         where p.pronamespace = 'public'::regnamespace
           and not exists (select 1 from pg_depend d where d.classid = 'pg_proc'::regclass
                           and d.objid = p.oid and d.deptype = 'e')
           and has_function_privilege('anon', p.oid, 'execute'))
            then 'ok' else 'MISSING — some public function is anon-executable' end;
