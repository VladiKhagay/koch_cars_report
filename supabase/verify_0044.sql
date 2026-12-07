-- Read-only check that 0044 (meal-voucher roster and monthly counts) is in
-- place. Paste into the Supabase SQL editor. Every row should read 'ok'.
-- Nothing here writes.
--
-- Catalog checks only. For behaviour, run supabase/scenarios_0044.sql on a
-- non-production copy.

select 'meal_roster, meal_counts, meal_audit exist' as check,
       case when to_regclass('public.meal_roster') is not null
             and to_regclass('public.meal_counts') is not null
             and to_regclass('public.meal_audit') is not null
            then 'ok' else 'MISSING — run 0044' end as status

union all
select 'RLS is on for all three tables',
       case when (select bool_and(relrowsecurity) from pg_class
                  where oid in ('public.meal_roster'::regclass, 'public.meal_counts'::regclass,
                                'public.meal_audit'::regclass))
            then 'ok' else 'OFF — a grant alone decides access' end

union all
select 'roster and counts have select/insert/update policies for admin + own-site manager',
       case when (
         select count(*) from pg_policies
         where schemaname = 'public' and tablename in ('meal_roster', 'meal_counts')
           and cmd in ('SELECT', 'INSERT', 'UPDATE')
           and coalesce(qual, with_check, '') like '%''admin''%'
           and coalesce(qual, with_check, '') like '%''manager''%'
           and coalesce(qual, with_check, '') like '%site_id%'
       ) = 6
       and not exists (
         select 1 from pg_policies
         where schemaname = 'public' and tablename in ('meal_roster', 'meal_counts')
           and cmd = 'UPDATE' and (qual is null or with_check is null)
       ) then 'ok' else 'STALE — a policy is missing or lacks USING / WITH CHECK' end

union all
select 'no DELETE / ALL policy on the meal tables, no policy at all on meal_audit',
       case when not exists (
         select 1 from pg_policies
         where schemaname = 'public'
           and (tablename = 'meal_audit'
                or (tablename in ('meal_roster', 'meal_counts') and cmd in ('DELETE', 'ALL')))
       ) then 'ok' else 'LEAK — a delete policy or a meal_audit policy exists' end

union all
select 'one live name per site, case-insensitive (partial unique index)',
       case when exists (
         select 1 from pg_indexes
         where schemaname = 'public' and tablename = 'meal_roster'
           and indexname = 'meal_roster_live_name_key'
           and indexdef like 'CREATE UNIQUE INDEX%'
           and indexdef like '%lower(name)%'
           and indexdef like '%deleted_at IS NULL%'
       ) then 'ok' else 'MISSING — duplicate live names allowed' end

union all
select 'name CHECK: 1..60, refused characters, trimmed',
       case when exists (
         select 1 from pg_constraint
         where conrelid = 'public.meal_roster'::regclass and conname = 'meal_roster_name_check'
           and pg_get_constraintdef(oid) like '%char_length(name)%'
           -- strpos, not LIKE (backslash is LIKE's escape). 0044 writes \uXXXX
           -- escapes and pg_get_constraintdef prints them back as typed; a
           -- missing backslash means 0044 ran with standard_conforming_strings
           -- off and the classes match the wrong characters.
           and strpos(pg_get_constraintdef(oid), '[\u0001-\u001F\u007F-\u009F\u00AD\u061C\u200B-\u200F\u2028-\u202E\u2060-\u2069\uFEFF]') > 0
           and strpos(pg_get_constraintdef(oid), '^[[:space:]\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]') > 0
           and strpos(pg_get_constraintdef(oid), '[[:space:]\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]$') > 0
       ) then 'ok' else 'MISSING — bad names accepted' end

union all
select 'count CHECK 0..999 and month CHECK (the 1st)',
       case when (
         select count(*) from pg_constraint
         where conrelid = 'public.meal_counts'::regclass
           and conname in ('meal_counts_count_check', 'meal_counts_month_check')
       ) = 2 then 'ok' else 'MISSING — counts or months unchecked' end

union all
select 'meal_counts primary key (roster_id, month)',
       case when exists (
         select 1 from pg_constraint
         where conrelid = 'public.meal_counts'::regclass and contype = 'p'
           and pg_get_constraintdef(oid) = 'PRIMARY KEY (roster_id, month)'
       ) then 'ok' else 'MISSING — two rows per name per month possible' end

union all
select 'every FK to sites is still NO ACTION (meal tables included)',
       case when (
         select count(*) from pg_constraint
         where contype = 'f' and confrelid = 'public.sites'::regclass
           and conrelid in ('public.meal_roster'::regclass, 'public.meal_audit'::regclass)
           and confdeltype = 'a'
       ) = 2
       and not exists (
         select 1 from pg_constraint
         where contype = 'f' and confrelid = 'public.sites'::regclass and confdeltype <> 'a'
       ) then 'ok' else 'STALE — deleting a site would cascade or clear' end

union all
select 'guard and audit triggers present and enabled',
       case when (
         select count(*) from pg_trigger
         where not tgisinternal and tgenabled <> 'D'
           and ((tgrelid = 'public.meal_counts'::regclass and tgname in ('meal_counts_guard', 'meal_counts_audit'))
             or (tgrelid = 'public.meal_roster'::regclass and tgname in ('meal_roster_guard', 'meal_roster_audit')))
       ) = 4 then 'ok' else 'MISSING — key changes, future months or audit unguarded' end

union all
select 'counts guard uses Israel time',
       case when exists (
         select 1 from pg_proc
         where oid = 'public.meal_counts_guard()'::regprocedure
           and prosrc like '%Asia/Jerusalem%'
       ) then 'ok' else 'STALE — month boundary not Israel time' end

union all
select 'audit functions are security definer with a fixed search_path',
       case when (
         select count(*) from pg_proc
         where oid in ('public.meal_roster_audit()'::regprocedure, 'public.meal_counts_audit()'::regprocedure)
           and prosecdef and proconfig @> array['search_path=public']
       ) = 2 then 'ok' else 'STALE — audit writes run as the caller' end

union all
select 'anon: no privilege on the meal tables',
       case when not has_table_privilege('anon', 'public.meal_roster', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
             and not has_table_privilege('anon', 'public.meal_counts', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
             and not has_table_privilege('anon', 'public.meal_audit', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
             and not has_any_column_privilege('anon', 'public.meal_roster', 'SELECT,INSERT,UPDATE,REFERENCES')
             and not has_any_column_privilege('anon', 'public.meal_counts', 'SELECT,INSERT,UPDATE,REFERENCES')
            then 'ok' else 'LEAK — anon holds a meal-table privilege' end

union all
select 'anon: no EXECUTE on the new functions',
       case when not exists (
         select 1 from pg_proc
         where proname in ('meal_counts_guard', 'meal_roster_guard', 'meal_roster_audit', 'meal_counts_audit')
           and pronamespace = 'public'::regnamespace
           and has_function_privilege('anon', oid, 'EXECUTE')
       ) then 'ok' else 'LEAK — anon may execute a 0044 function (N-1)' end

union all
select 'authenticated: nothing on meal_audit',
       case when not has_table_privilege('authenticated', 'public.meal_audit', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
             and not has_any_column_privilege('authenticated', 'public.meal_audit', 'SELECT,INSERT,UPDATE,REFERENCES')
            then 'ok' else 'LEAK — the API reaches meal_audit' end

union all
select 'authenticated: no DELETE/TRUNCATE on roster or counts',
       case when not has_table_privilege('authenticated', 'public.meal_roster', 'DELETE,TRUNCATE')
             and not has_table_privilege('authenticated', 'public.meal_counts', 'DELETE,TRUNCATE')
            then 'ok' else 'LEAK — hard delete granted' end

union all
select 'authenticated: roster insert (site_id, name), update (name, deleted_at) only',
       case when not has_table_privilege('authenticated', 'public.meal_roster', 'INSERT')
             and not has_table_privilege('authenticated', 'public.meal_roster', 'UPDATE')
             and has_column_privilege('authenticated', 'public.meal_roster', 'site_id', 'INSERT')
             and has_column_privilege('authenticated', 'public.meal_roster', 'name', 'INSERT')
             and not has_column_privilege('authenticated', 'public.meal_roster', 'id', 'INSERT')
             and not has_column_privilege('authenticated', 'public.meal_roster', 'deleted_at', 'INSERT')
             and not has_column_privilege('authenticated', 'public.meal_roster', 'created_at', 'INSERT')
             and has_column_privilege('authenticated', 'public.meal_roster', 'name', 'UPDATE')
             and has_column_privilege('authenticated', 'public.meal_roster', 'deleted_at', 'UPDATE')
             and not has_column_privilege('authenticated', 'public.meal_roster', 'site_id', 'UPDATE')
             and not has_column_privilege('authenticated', 'public.meal_roster', 'id', 'UPDATE')
             and not has_column_privilege('authenticated', 'public.meal_roster', 'created_at', 'UPDATE')
            then 'ok' else 'LEAK — a roster column (site_id?) is writable' end

union all
select 'authenticated: counts select/insert/update (upsert)',
       case when has_table_privilege('authenticated', 'public.meal_counts', 'SELECT')
             and has_table_privilege('authenticated', 'public.meal_counts', 'INSERT')
             and has_table_privilege('authenticated', 'public.meal_counts', 'UPDATE')
            then 'ok' else 'MISSING — the Meals screen cannot save' end

union all
select 'lower() folds Cyrillic here (case-insensitive names need it)',
       case when lower('ИВАН') = 'иван' then 'ok' else 'CHECK — lc_ctype does not fold Cyrillic' end;
