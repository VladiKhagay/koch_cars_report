-- Read-only check that 0045 (crew in the vehicle lookup) is in place. Paste
-- into the Supabase SQL editor. Every row should read 'ok'. Nothing here
-- writes. supabase/verify_0037.sql still passes after 0045 (the 0037 body is
-- kept). For behaviour, run supabase/scenarios_0045.sql on a non-production copy.

select 'lookup_vehicle: result columns are exactly the 0037 ones + crew (no email, ids, pay, notes)' as check,
       case when pg_get_function_result('public.lookup_vehicle(text)'::regprocedure)
                 = 'TABLE(created_at timestamp with time zone, site_name text, plate text, vin text, brand text, '
                   'service_name_en text, service_name_ru text, service_name_he text, crew text)'
            then 'ok' else 'WRONG COLUMNS — run 0045' end as status

union all
select 'lookup_vehicle: 0045 body (crew rule, staff guard, 4+ chars, escaped), security definer',
       case when exists (
         select 1 from pg_proc p
         where p.oid = 'public.lookup_vehicle(text)'::regprocedure
           and p.prosecdef
           and p.prosrc like '%worker_label%'
           and p.prosrc like '%nullif(btrim(cu.name), '''')%'
           and p.prosrc like '%''worker'', ''manager'', ''admin''%'
           and p.prosrc like '%length(q) < 4%'
           and p.prosrc like '%ilike pat escape%'
       ) then 'ok' else 'STALE — run 0045' end

union all
select 'lookup_vehicle: authenticated may execute, anon may not',
       case when has_function_privilege('authenticated', 'public.lookup_vehicle(text)', 'execute')
             and not has_function_privilege('anon', 'public.lookup_vehicle(text)', 'execute')
            then 'ok' else 'GRANTS WRONG — re-run the grant/revoke in 0045' end;
