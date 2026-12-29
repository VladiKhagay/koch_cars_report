# Correct a typed worker name in Job Detail (migration 0049)

- **Shipped:** 2026-12-30 · [#41](https://github.com/VladiKhagay/koch_cars_report/pull/41) `4504c40` · Migration: 0049 (applied by hand 2026-12-29, verified by the maintainer)
- **Brief:** none (kept in the conversation)

## Goal and AC
A job logged under a typed name (a person with no account) could not have that name corrected.

- AC-1 (admin/manager can correct an existing typed name; saved, trimmed, audited). **Verified:** `scenarios_0049.sql` for both roles; the maintainer tested the screen on a local stack.
- AC-2 (a blank name blocks Save). **Verified:** unit test.
- AC-3 (an unlabelled job never gains a name, reassigning clears it, a worker's write is reverted). **Verified:** `scenarios_0049.sql`, and three deliberately broken guards each fail it.
- AC-4 (untouched saves send no `worker_label`). **Verified:** unit test.
- AC-5 (verify, scenarios, rollback, docs). **Verified:** the down restores the 0040 body (same hash).

## What happened
- It looked like a missing field, but the 0040 trigger refused the change too, so the web fix alone would have failed on save.
- Only replacing an existing name was opened up. Adding one to an unlabelled job would take it out of the owner's pay, so that is still refused.
- The first draft of the scenario and the unit test renamed "Moshe" to "Moshe", which proves nothing. Caught before the first run.
- Another session switched the main folder's branch during the task. Local testing moved to a worktree with a second stack on ports 5174/8788.
- The throwaway-database stub was needed again, so it is now a script (`supabase/throwaway.sh`), as the 0048 entry asked.

## Review findings
- Code and security review: nothing blocking.
- Fixed: the All jobs name filter stayed cached after a reassignment; SECURITY-NOTES §19 now says totals per typed name follow a rename, past periods included.
- Left open: every Job Detail save resends `worker_id`, so a stale save undoes someone else's reassignment (older than this task). No "this person has an account" hint when a corrected name matches one, unlike New Job. A label of only NBSP passes the 0040 CHECK through a direct API call.

## Lessons
| Lesson | Promoted to | Where |
|---|---|---|
| A column frozen by a trigger leaves typos unfixable; decide the correction path when freezing one | rule | `.claude/rules/migrations.md` |
| A scenario must fail at the migration before its own | check | `supabase/throwaway.sh` |
| Another session can switch the main folder's branch mid-task; check, and test from a worktree on other ports | rule | `docs/architecture/operations.md` §8 |
