# DB advisor cleanup (migration 0046): plan, not built

Status: **plan**, 2026-12-27. Build goes through `/engineer` after the user's OK. Chosen for a quiet month (831 jobs in December, low traffic) so the hand-applied migration lands when a mistake hurts least.

## Evidence (live project, 2026-12-27)
Supabase advisors and catalog queries (read-only):

- **Performance (WARN):**
  - `users_select` calls `auth.uid()` bare, so it is re-evaluated per row (`auth_rls_initplan`).
  - `sites`, `users` and `user_sites` each have a `*_select` policy plus a `*_write` policy `FOR ALL`. Every SELECT evaluates both (`multiple_permissive_policies`). The same holds for `job_client_prices` and `job_service_client_prices` (`*_admin` ALL + `*_carasso` SELECT).
- **Performance (INFO):**
  - 5 foreign keys have no index: `audit_log.user_id`, `jobs.duplicate_of_job_id`, `meal_audit.roster_id/site_id/user_id`.
  - `jobs_coworker_ids_idx` has never been used.
  - All tables are tiny (DB 17 MB, 1,744 jobs, 280 audit rows), so none of this is felt today.
- **Security (WARN):**
  - 30 trigger functions (`returns trigger`) are executable by `authenticated`. Several are also executable by `anon`, through explicit `anon` grants and `PUBLIC` (`=X`): `jobs_apply_worker_price`, `jobs_guard_coworkers`, `jobs_guard_worker_columns`, `service_client_prices_keep_active`, `services_guard_worker_price`, `services_require_client_price`, `set_updated_at`, `photos_stamp_video_expiry`.
  - Postgres does not check EXECUTE when a trigger fires, so revoking these doesn't change trigger behaviour.
  - `current_app_user()` is still executable by `anon` through **`PUBLIC`**. 0010 revoked only the explicit `anon` grant (proacl `{=X/postgres,…}`). It returns nothing without a JWT, but it is a regression of the N-1 intent.
  - 4 functions have a mutable `search_path`: `set_updated_at`, `photos_stamp_video_expiry`, `audit_diff`, `photos_guard_update`. All are `security invoker`.
- **Security (accepted, no change):**
  - `jobs_carasso` and `services_carasso` are owner-rights views by design (SECURITY-NOTES, Carasso section).
  - `meal_audit` has RLS and no policies by design (SQL editor only, 0044).
- **Auth dashboard settings (user, not migration):** OTP expiry is over 1 h; leaked-password protection is off.

## Brief
**Goal:** clear the actionable Supabase advisor warnings with one migration that changes **no behaviour for any role**: same rows visible, same writes allowed, same trigger effects.

**In scope:**
1. `users_select`: `auth.uid()` → `(select auth.uid())`.
2. Split each `FOR ALL` write policy that overlaps a SELECT policy into `INSERT`, `UPDATE` and `DELETE` policies with the same expression: `sites_write`, `users_write`, `user_sites_write`, `job_client_prices_admin`, `job_service_client_prices_admin`. For the two price tables, admin SELECT stays possible: either merge admin into the select policy, or keep an admin SELECT policy. The planner decides, as long as the visible rows are identical.
3. Revoke `EXECUTE` on every `returns trigger` function in `public` from `PUBLIC`, `anon` and `authenticated`.
4. Revoke `EXECUTE` on `current_app_user()` from `PUBLIC` (keep `authenticated` and `service_role`).
5. `set search_path = public` (or `public, pg_temp`) on the 4 mutable functions.
6. Index the 5 unindexed foreign keys. Cheap, and it future-proofs deletes and joins.

**Out of scope:**
- Dropping `jobs_coworker_ids_idx`. It is unused only because the data is small; the coworker filter may need it later.
- Rewriting the Carasso views.
- Supabase region move, the Auth dashboard settings, Analytics query tuning.
- Any web or Worker change.

**Constraints:**
- Write, never apply: the user applies it in the SQL editor.
- New migration `0046`. Header gives deploy order (`0046` only; web and Worker unaffected) and a commented `down`.
- Ship `verify_0046.sql` (read-only) and `scenarios_0046.sql`.
- Test on a throwaway Postgres + PostgREST stack with all migrations, per the rules.
- Update data-model.md and SECURITY-NOTES.

## Acceptance criteria
- **AC-1** After 0046, the advisor lints `auth_rls_initplan` and `multiple_permissive_policies` are gone for `users`, `sites`, `user_sites`, `job_client_prices` and `job_service_client_prices`.
- **AC-2** Row visibility and write permissions are unchanged for `anon`, worker, manager, admin and carasso on those 5 tables. Proved by `scenarios_0046.sql`, which runs the same matrix before and after on the throwaway DB.
- **AC-3** No `returns trigger` function in `public` is executable by `PUBLIC`, `anon` or `authenticated`. Every trigger still fires: job create, edit, coworker guard, price snapshot, audit, photo insert and update, meal counts. Proved by scenarios exercising each trigger path as a normal role.
- **AC-4** `current_app_user()` is not executable by `anon` (including through `PUBLIC`), and is still executable by `authenticated`. The app's RLS works for signed-in users.
- **AC-5** The 4 functions have a fixed `search_path`; `function_search_path_mutable` is gone.
- **AC-6** The 5 foreign keys have covering indexes; `unindexed_foreign_keys` is gone.
- **AC-7** `verify_0046.sql` checks AC-1, 3, 4, 5 and 6 from the catalog, prints ok or MISSING per item, and is read-only.
- **AC-8** The migration is idempotent where possible (`if exists` / `if not exists`), runs in one transaction, and its header has the deploy order and a commented `down`.
- **AC-9** data-model.md (migration table + section) and SECURITY-NOTES (new section: what was revoked and why it is safe) are updated.
- **AC-10** The app's real queries for each role run unchanged against the throwaway PostgREST: job list, job detail, new job, users and sites admin, Carasso list.

## Plan (planner, 2026-12-27)

The live catalog has **29** `returns trigger` functions in `public`. The brief's "30" was a miscount. All 29 are defined in the migrations.

### 1. Policies
- `users_select` (from `0019:204`): `alter policy … using (auth_id = (select auth.uid()) or exists (… role in ('admin','manager')))`.
- `sites_write` (`0001:186`), `users_write` (`0001:208`) and `user_sites_write` (`0027:42`) are `FOR ALL` with `ADMIN` in both clauses. Each becomes three policies with identical expressions:
  - `<t>_insert`: `with check`;
  - `<t>_update`: `using` and `with check`;
  - `<t>_delete`: `using`.
- Price tables: drop `job_client_prices_admin` (`0027:262`) and `job_service_client_prices_admin` (`0033:197`), and add the same insert/update/delete trio.
  - The admin read moves into the existing `*_carasso` SELECT policy (`0038:70,79`) as an `ADMIN or (…carasso expr…)` arm.
  - Doing it with `alter policy` keeps the policy names, so `verify_0038` stays green. Each gets a `comment on policy`.
- **Why rows are identical:**
  - Permissive policies are OR-ed, so before = `ADMIN ∨ CARASSO` = after.
  - On `sites`, `users` and `user_sites`, every remaining SELECT policy already admits admin through a row-independent arm. Losing the `FOR ALL`'s SELECT contribution therefore changes nothing. That includes `RETURNING`, update/delete with a `WHERE`, and upsert.
- **Real client paths to exercise:**
  - `admin/Sites.tsx:119,136,151,162`: update/delete `.select('id')`.
  - `JobDetail.tsx:232`: admin upsert on `job_service_client_prices`.
  - `carasso.ts:101,105`: `user_sites` insert/delete.
  - `admin/Users.tsx:141`: users update.

### 2. Trigger functions
- Revoke `EXECUTE` from `public`, `anon` and `authenticated` with a loop over every non-extension `returns trigger` function in `public`, rather than a hard-coded list.
- Postgres checks EXECUTE only at `CREATE TRIGGER`, not when a trigger fires. Scenarios part C proves it.
- Trigger functions can't be called directly (`0A000`), and nothing calls them directly anyway.
- `audit_diff` is a helper, not a trigger function; it was already revoked in `0034:261`.

### 3. `current_app_user()`
- `grant execute … to authenticated, service_role` **first**, so signed-in RLS never depends on defaults or `PUBLIC`. Then `revoke … from public, anon`.
- About 140 references, all in RLS policies, owner-rights RPCs or views, and trigger functions. None is in `web/src` or `worker/src`.
- **Behaviour change for anon only:** anon reads of `sites`, `users`, `jobs`, `photos`, `services` and the security-invoker views go from `200 []` to `401` (42501). The rows are the same: none.
- No legitimate anonymous path exists:
  - The Worker always forwards the user JWT.
  - `forgotPassword` uses the service key.
  - Backups use `pg_dump`.
  - The web queries only after a session exists.

### 4. `search_path`
`alter function … set search_path = public` for `set_updated_at()`, `photos_stamp_video_expiry()`, `photos_guard_update()` and `audit_diff(jsonb, jsonb, text[])`. Their bodies use pg_catalog only. The rollback is `reset search_path`.

### 5. Indexes
Plain B-tree indexes inside the transaction (the tables are tiny):
- `audit_log_user_id_idx`
- `jobs_duplicate_of_job_id_idx`
- `meal_audit_roster_id_idx`
- `meal_audit_site_id_idx`
- `meal_audit_user_id_idx`

The advisor will list them as `unused_index` INFO; that's expected.

### 6. Verify, scenarios, test stack
- **`verify_0046.sql`:** read-only, `ok`/`MISSING` rows for AC-1, 3, 4, 5 and 6.
  - `PUBLIC` grants are read with `aclexplode(coalesce(proacl, acldefault('f', proowner)))`.
- **`scenarios_0046.sql`:**
  - **A.** Role × table × operation matrix, run on **both** the 0045 and the 0046 DB and diffed. The roles are anon, worker, manager, admin, carasso and inactive; the price switch is tested on and off.
  - **B.** Post-0046 grants.
  - **C.** A smoke test of every trigger path the older scenarios don't cover.
  - **D.** Re-run the scenarios for 0035, 0037, 0038 and 0040–0045 on the 0046 DB.
- **Throwaway stack:** Postgres 16 with a Supabase stub. Supabase's **default privileges must be set before 0001**, or the before-state is wrong. Add PostgREST for AC-10.

### 7. Rollback (commented in the header)
Restores the `FOR ALL` policies and the 0038 `*_carasso` text, then re-grants from the live ACLs captured on 2026-12-27:
- `PUBLIC` on `current_app_user`, `jobs_apply_worker_price`, `jobs_guard_coworkers`, `jobs_guard_worker_columns`, `photos_stamp_video_expiry`, `service_client_prices_keep_active`, `services_guard_worker_price`, `services_require_client_price` and `set_updated_at`;
- `anon` on `jobs_apply_worker_price`, `services_guard_worker_price` and `set_updated_at`;
- `authenticated` on all 29.

It then resets `search_path` and drops the 5 indexes. Run the 0038 down only **after** the 0046 down.

### 8. Order, risks, docs
- **Order:** the `current_app_user` grant, then its revoke, then policies, the trigger revoke loop, `search_path`, indexes. All of it in one transaction, re-runnable.
- **Old verify scripts:** `verify_0041.sql:41-53` and `verify_0042.sql:73-85` expect one `sites_write`/`ALL` policy. Update them to expect the admin-only insert/update/delete trio.
- **Rule:** add "trigger functions: revoke execute from public, anon, authenticated" to `.claude/rules/migrations.md`, because Supabase defaults re-grant new functions to `authenticated`.
- **Docs:**
  - data-model.md: an "Advisor cleanup (0046)" paragraph.
  - SECURITY-NOTES: a new §16, and fix line 572 ("`sites_write` is the only write policy").

### Added acceptance criteria
- **AC-2 amended:** for anon on `sites` and `users`, "unchanged" means still no rows; the response changes from `[]` to `401`.
- **AC-11:** `verify_0038`, `0041`, `0042` (after the edits), `0044` and `0045` all report ok on the 0046 DB.
- **AC-12:** the existing scenarios for 0035, 0037, 0038 and 0040–0045 pass on the 0046 DB.
- **AC-13:** after the user applies 0046, the advisors are re-run read-only. The only new items allowed are `unused_index` INFO entries for the 5 new indexes.

## Advocate challenge (plan ledger, 2026-12-27)

> **Correction (build, 2026-12-29):** anon reads of `sites` are already `401` at 0045 (`sites_select` reads `user_sites`, where anon has no grant), so the 0047 change `200 []` → `401` applies to `users`, `jobs` etc., not to `sites` (§3, AC-2 amended, D1 and Final scope above/below).
| # | Point | Disposition |
|---|---|---|
| D1 | The `current_app_user` PUBLIC revoke breaks the brief's "no behaviour change": Postgres checks EXECUTE at query start, so anon reads go `200 []` → `401`, and the security gain is nil (the function already returns nothing to anon) | **Accepted.** Moved out of 0046 into an optional **0047**, which needs the user's explicit yes. 0046 makes no client-visible change. |
| D2 | Name the real anon paths: an expired JWT is rejected by PostgREST before the role switch, so only requests sent with no JWT are affected; anon PATCH goes 0 rows → 401, which `jobs.ts` treats as retry | **Accepted** for 0047's matrix. "Expired sessions" dropped from the risks. |
| D3 | Rewriting `verify_0041/0042` to expect the trio makes them fail on DBs between 0041 and 0045 | **Accepted:** the check accepts either shape ("only admin-gated write policies on sites, none for other roles"). |
| D4 | Stub fidelity is assumed: matrix A proves nothing unless stub ACLs, table grants and policies at 0045 match live | **Accepted:** dump `proacl` (29 functions plus `current_app_user`), `relacl` (5 tables) and `pg_policies` read-only from live and from the stub at 0045, and diff them before trusting matrix A. |
| D5 | A REVOKE by a non-owner only warns, so the transaction still commits | **Checked:** all 30 functions are owned by `postgres` (live, 2026-12-27). The loop still filters on `proowner = 'postgres'::regrole`, and `verify_0046` flags any leftover grant. |
| D6 | Split into two migrations | **Accepted** (same as D1). |
| D7 | The 5 FK indexes are YAGNI: deletes are soft, tables are tiny, and the change trades one INFO lint for five `unused_index` INFO lints | **Accepted:** item 6 dropped; AC-6 and the index part of AC-13 removed. |
| D8 | The policy split holds; keep no `TO` clause; parenthesise the merged arm; `verify_0038` can't catch a bad merge, so scenario 0038 must | **Accepted** as build notes. |
| D9 | The trigger revoke is safe (EXECUTE is checked only at CREATE TRIGGER; Studio and pg_dump run as owner) | Noted. |
| D10 | No ADR or lesson conflict; add the migrations rule line | Noted. |

### Final scope
- **0046** (no behaviour change):
  - `users_select` initplan;
  - split the 5 `FOR ALL` write policies, with the admin arm merged into `*_carasso`;
  - revoke trigger-function EXECUTE from `public`, `anon` and `authenticated`;
  - fix the 4 `search_path`s;
  - verify and scenarios;
  - `verify_0041/0042` accept either shape;
  - the rule line in `migrations.md`;
  - docs.
- **0047** (optional, user decision): revoke `current_app_user()` from `PUBLIC`, after an explicit grant to `authenticated` and `service_role`. Anon reads change `200 []` → `401`.
- **Dropped:** the FK indexes.
