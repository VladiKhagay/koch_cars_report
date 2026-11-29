/** A Postgres uuid. Also guards ids that go into a PostgREST `or` string (lib/jobs.ts). Dependency-free on purpose. */
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
