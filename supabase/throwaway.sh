#!/usr/bin/env bash
# Try migrations on a disposable local Postgres 16 (Docker), never a real one.
#   supabase/throwaway.sh 0049   apply 0001..0049; scenarios_0049 must FAIL at
#                                0048 and pass at 0049; verify_0049 all ok
# Scenarios must create their own fixtures (0035-0044 need existing users, so
# they fail here), and a migration that keeps behaviour the same (0046) needs
# the before/after diff instead.
# The container is removed on exit. The stub's grants copy Supabase's defaults
# but are not compared with production: see .claude/rules/migrations.md.
set -euo pipefail
n=${1:?usage: supabase/throwaway.sh 00NN}
cd "$(dirname "$0")"
c=vpt-throwaway-$$
trap 'docker rm -f "$c" >/dev/null 2>&1 || true' EXIT
P() { docker exec -i "$c" psql -U postgres -q -v ON_ERROR_STOP=1 "$@"; }

target=(migrations/"$n"_*.sql)
[ -f "${target[0]}" ] || { echo "no migration $n"; exit 1; }
for f in "scenarios_$n.sql" "verify_$n.sql"; do [ -f "$f" ] || { echo "missing $f"; exit 1; }; done
docker run -d --rm --name "$c" -e POSTGRES_PASSWORD=x postgres:16 >/dev/null
# Over TCP: the image's init-time server listens on the socket only.
for _ in $(seq 30); do docker exec "$c" pg_isready -h 127.0.0.1 -U postgres -q && break; sleep 1; done
docker exec "$c" pg_isready -h 127.0.0.1 -U postgres -q || { echo "Postgres not ready"; exit 1; }

P <<'SQL'
create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
create schema auth; create table auth.users(id uuid primary key default gen_random_uuid(), email text);
create function auth.uid() returns uuid language sql stable as $$ select nullif(coalesce(nullif(current_setting('request.jwt.claim.sub',true),''), nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'sub'),'')::uuid $$;
create function auth.role() returns text language sql stable as $$ select nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'role' $$;
create schema extensions;
grant usage on schema auth, public, extensions to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
SQL

for f in migrations/0*.sql; do
  if [ "$f" = "${target[0]}" ]; then
    if out=$(P < "scenarios_$n.sql" 2>&1); then echo "FAIL: scenarios_$n passes without $n"; exit 1; fi
    # The reason is for you to read: it should be the behaviour $n changes.
    echo "scenarios_$n without $n:"
    grep 'ERROR:' <<<"$out" || { echo "FAIL: no SQL error"; echo "$out"; exit 1; }
  fi
  out=$(P < "$f" 2>&1) || { echo "FAIL: $f"; echo "$out"; exit 1; }
  [ "$f" = "${target[0]}" ] && break
done
echo "scenarios_$n with $n:"
P < "scenarios_$n.sql"
out=$(P -tA < "verify_$n.sql"); echo "$out"
if grep -qv '|ok$' <<<"$out"; then echo "FAIL: verify_$n"; exit 1; fi
