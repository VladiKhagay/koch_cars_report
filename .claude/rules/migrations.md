---
paths:
  - "supabase/**"
  - "car-prep-tracker/supabase/**"
---

# Supabase migration rules

Loaded when touching `supabase/`. Background: [ADR-0001](../../docs/decisions/0001-database-is-the-authorization-layer.md), [data model](../../docs/architecture/data-model.md), [SECURITY-NOTES](../../docs/security/SECURITY-NOTES.md).

- **RLS is the authorization layer.** New data access = an RLS policy or a `security invoker`/`security definer` RPC. A UI-only guard is not a control.
- Plain SQL, next number (`00NN_<slug>.sql`). **Never edit a migration that may already be applied**; write a new one.
- **Write, never apply.** Migrations are applied by hand in the Supabase SQL editor by the user. Never run one against real data.
- Every migration header states **deploy order** (e.g. `00NN -> Worker -> web`) and **rollback**, with the `down` commented in the file when one exists.
- Ship a read-only `supabase/verify_00NN.sql`; behaviour scenarios go in `scenarios_00NN.sql` (branch DB only).
- Never drop or collapse a table that can hold several rows per parent without a lossless backfill and a verify script (0005 lost `job_services`).
- Deletion is soft (`deleted_at`, photo tombstones `removed_at`). No hard `DELETE` on `services`.
- Prices are **snapshots** stamped by triggers, never taken from the client.
- Manager/admin changes are audited by triggers in the same transaction; keep that true for new tables.
- **Column grants don't protect key columns from PostgREST upserts**: an upsert sends every column. Make key columns immutable with a `BEFORE UPDATE` trigger that raises on `IS DISTINCT FROM` (0044 `meal_counts_guard`).
- Invisible or format characters (NBSP, zero-width, bidi, BOM) go in SQL as `\uXXXX` escapes, never raw: editors strip them and verify scripts can't match them. `web/src/lib/sqlInvisibleChars.test.ts` enforces this (0043 is grandfathered).
- Before handing a migration over, apply 0001..00NN to a throwaway `postgres:16` container with a small Supabase stub (roles, `auth.users`, `auth.uid()` from JWT claims) and run its `verify`/`scenarios`. Add the local `postgrest/postgrest` image to try the client's real queries. Set Supabase's default privileges in the stub **before** 0001, and diff the stub's `proacl`/`relacl`/`pg_policies` at the base migration against a read-only live dump before trusting any before/after diff (0046).
- `supabase/throwaway.sh 00NN` does the basic run: applies 0001..00NN to a disposable container, checks `scenarios_00NN.sql` **fails** at the migration before and passes at 00NN, then runs `verify_00NN.sql`. A scenario that passes without the migration proves nothing (0049).
- A trigger that freezes a column ("set only at insert") needs its reason in the header and a decision on how a typo gets fixed. 0040 froze `jobs.worker_label` and users could not correct a name until 0049.
- Verify scripts that match policy text by keyword can pass wrong logic (`true or admin`, bad parentheses). Put hard behaviour assertions in `scenarios_00NN.sql` and prove each check fails on a deliberate mutant (0046).
- New functions: `revoke execute ... from public, anon`. Revoking from only one is not enough: Supabase grants both (SECURITY-AUDIT N-1; `current_app_user` kept PUBLIC after 0010). Check with `aclexplode(coalesce(proacl, acldefault('f', proowner)))`, grantee 0 = PUBLIC.
- Trigger functions (`returns trigger`): `revoke execute ... from public, anon, authenticated`. Supabase's default privileges re-grant every new function to `authenticated`; triggers fire without EXECUTE (0046).
- Update `docs/architecture/data-model.md` (migration table + section) and `docs/security/SECURITY-NOTES.md` (new numbered section) in the same change.
