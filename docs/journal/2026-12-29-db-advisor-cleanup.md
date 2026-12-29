# Supabase advisor cleanup (migration 0046), no behaviour change

- **Shipped:** 2026-12-29 · [#34](https://github.com/VladiKhagay/koch_cars_report/pull/34) `6f84ace` · Migration: 0046 (applied by hand 2026-12-29 19:37 UTC, `verify_0046` all ok)
- **Brief:** docs/journal/archive/db-advisor-cleanup.md (evidence, ACs, plan, advocate ledger, final scope)

## Goal and AC
A quiet month (December) was used to clear the actionable Supabase advisor warnings with a hand-applied migration that changes nothing any role can see or do.

- AC-1 (no `auth_rls_initplan`, no `multiple_permissive_policies` on the 5 tables). **Verified:** advisors re-run on live after apply.
- AC-2 (same rows and writes for anon, worker, manager, admin, carasso, inactive). **Verified:** the role × table × operation matrix is identical on 0045 and 0046 throwaway DBs, with hard assertions and mutants that fail.
- AC-3 (no trigger function executable by PUBLIC/anon/authenticated; every trigger still fires). **Verified:** `verify_0046`, scenarios part C, advisors.
- AC-4 (`current_app_user()` unchanged). **Verified:** `verify_0046`; its PUBLIC revoke was split off as optional 0047, not built.
- AC-5 (fixed `search_path` on 4 functions). **Verified:** `verify_0046`, advisors.
- AC-6 (FK indexes). **Dropped** by the advocate: deletes are soft and tables tiny; the 5 INFO notices stay.
- AC-7..9 (read-only verify, one re-runnable transaction with a commented down, docs). **Verified:** down restores the 0045 catalog exactly on a copy; data-model, overview, SECURITY-NOTES §16 updated.
- AC-10..12 (app's real requests through PostgREST, older verify and scenarios scripts on 0046). **Verified** on the throwaway stack.
- AC-13 (advisors after apply). **Verified:** only expected items remain (0047's `current_app_user`, the 16 RPCs the app needs, the intentional Carasso views, `meal_audit` by design, FK/unused-index INFO, two Auth dashboard settings).

## What happened
- Evidence came from read-only advisor and catalog queries on live. The planner found 29 trigger functions (the brief guessed 30) and that `current_app_user()` was still anon-executable through **PUBLIC**: 0010 had revoked only the explicit `anon` grant.
- The advocate's main point: revoking `current_app_user()` from PUBLIC gains nothing (it already returns an all-NULL row to anon) but turns anon `200 []` into `401`, breaking the "no behaviour change" promise. It moved to an optional 0047. The FK indexes were dropped as YAGNI.
- The builder matched the throwaway stub's ACLs to a live catalog snapshot before trusting any before/after diff. That was needed: Supabase's default privileges have to be set before 0001, or the revokes pass trivially.
- Testing showed the plan was wrong about one thing: anon reads of `sites` already return 401 at 0045 (the policy reads `user_sites`, which anon can't select). Corrected in the docs before apply.
- `verify_0041/0042` pinned the old `sites_write` ALL policy; they now accept either shape so they don't fail on older DBs.

## Review findings
- Code review: no blocking. F1/F2 stale `users_write`/`sites_write` references (fixed); F3 the matrix only printed results, so a wrongly parenthesised admin arm would pass verify (fixed: hard assertions in scenarios part A); F4 runtime ACs not recorded (recorded here).
- Security review: no blocking. S1 §16 overstated matrix coverage (fixed); S2 the write-policy check only looked for the word 'admin', so `true or <ADMIN>` passed (fixed: require `role = 'admin'`, reject ` or `); O2 `search_path = ''` skipped (house convention is `public`; exposure unchanged); O3 wording fixed.

## Lessons
| Lesson | Promoted to | Where |
|---|---|---|
| Supabase also grants EXECUTE to PUBLIC; revoking only `anon` leaves anon access through PUBLIC. Revoke from `public, anon` (and `authenticated` for trigger functions) and check with `aclexplode(coalesce(proacl, acldefault('f', proowner)))` | rule + check | `.claude/rules/migrations.md`; `supabase/verify_0046.sql` |
| A throwaway-stack before/after diff proves nothing unless the stub's grants and policies at the base migration match live; set Supabase default privileges before 0001 and diff against a read-only live catalog dump | rule | `.claude/rules/migrations.md` |
| Keyword checks on policy text pass wrong logic (`true or admin`, bad parentheses); assert behaviour in scenarios and prove each check with a mutant that must fail | rule | `.claude/rules/migrations.md` |
