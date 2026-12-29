-- ===========================================================================
-- 0047 — current_app_user(): no EXECUTE for PUBLIC / anon
--
-- 0010 revoked current_app_user() from anon, but Supabase also grants new
-- functions to PUBLIC (proacl {=X/postgres,...}), so anon could still call it
-- (LESSONS 24). This finishes the 0010 intent (N-1): authenticated and
-- service_role keep EXECUTE (granted explicitly first, so signed-in RLS never
-- depends on PUBLIC); PUBLIC and anon lose it. After this, no function in
-- public is executable by anon.
--
-- Behaviour change, anon only (requests with no user JWT): reads/writes on
-- tables whose policies call current_app_user() (users, jobs, photos, services,
-- the security-invoker views ...) go 200 [] / 0 rows -> 401 (42501). The rows
-- are the same: none. Signed-in roles, SECURITY DEFINER RPCs (run as
-- postgres) and triggers are unaffected. No legitimate anon path exists: the
-- web app and the Worker always send the user JWT (or, in the Worker, the
-- service-role key) to PostgREST
-- (forgotPassword's anon call goes to /auth/v1, not PostgREST; can_write_photo
-- and can_view_photo were never anon-executable and fail closed). Prod
-- edge_logs 2026-12-28/29: no anon PostgREST request reached the database.
--
-- Deploy order: 0047 only; web and Worker unaffected. Re-runnable.
-- Check: supabase/verify_0047.sql (all ok).
--
-- Down-migration (restores the ACL captured live 2026-12-29:
-- {=X/postgres,postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}):
--   grant execute on function public.current_app_user() to public;
-- ===========================================================================

begin;
set local lock_timeout = '5s';

grant execute on function public.current_app_user() to authenticated, service_role;
revoke execute on function public.current_app_user() from public, anon;

commit;
