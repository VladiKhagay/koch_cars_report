# Meal-voucher counts per worker, with monthly Excel export

- **Shipped:** 2026-12-07 · PR / commit: [#11](https://github.com/VladiKhagay/koch_cars_report/pull/11), merge `65990a9` · Migration: 0044
- **Brief:** docs/journal/archive/meal-vouchers.md

## Goal and AC
Site managers (own site) and admins (any site) keep a monthly meal-voucher count per worker name and export it for accounting.

- AC-1 Add, rename and delete names (manager: own site; admin: any site). **Verified:** `scenarios_0044`, PostgREST smoke test, and the local Docker stack.
- AC-2 No cross-site access; workers and Carasso have none. **Verified:** RLS matrix in `scenarios_0044`, plus the security review.
- AC-3 Current month shows every live name (default 0); set or +/− saves and reloads. **Verified:** `meals.test.ts`, `mealSaveQueue.test.ts`, smoke test.
- AC-4 Past months editable; future months refused by both the UI and the DB. **Verified:** `MonthNav max` test, guard trigger in scenarios.
- AC-5 A deleted name stays visible in past months where it has a count. **Verified:** `mealRows` tests.
- AC-6 Duplicate, length, character and count bounds enforced. **Verified:** scenarios (including Иван/иван).
- AC-7 Every change is audited by the DB. **Verified:** audit rows checked in scenarios.
- AC-8 Excel per site and all-sites (he/en, zeros left out, duplicate names merged). **Verified:** `buildMealSheet` / `mergeMealRows` tests.
- AC-9 en/ru/he strings. **Verified:** `locales.test.ts`.
- AC-10 Migration header, verify, scenarios and docs; anon EXECUTE revoked. **Verified:** `verify_0044` all ok, applied in prod by the user.
- AC-11 Checks green. **Verified:** 765 web and 180 worker tests, CI on #11.
- AC-12..16 (no hard delete, no un-delete, Israel-time month, admin tab on phones, immutable keys). **Verified:** scenarios plus `mealsNav.test.tsx`.
- DoD e2e: **unmet**; the repo has no e2e harness.

## What happened
- **The roster is separate from users.** Some workers will never be app users, so the counts hang off a per-site list of free-text names rather than `users`.
- **Column grants weren't enough.** A PostgREST upsert sends every column, so column grants cannot stop `roster_id`/`month` from being changed. A guard trigger does that instead. Column grants still work on `meal_roster`, where there are no upserts.
- **verify_0044 first reported the name CHECK as MISSING.** The raw invisible characters in the CHECK didn't survive a pattern match. Rewritten as `\uXXXX` escapes, like 0040.
- **The editing tool has the same trap.** When writing the new check, the file tool turned `\u` escapes into raw characters. The check is therefore written with numeric code points only.
- **Throwaway local database.** Postgres 16 in Docker with a small Supabase stub (roles, `auth.users`, `auth.uid()` from JWT claims) plus a local PostgREST ran all 44 migrations, the scenarios, and all 14 of the screen's real queries before the user applied 0044.
- **Most review findings were races in the debounced save queue:** a stale failure reverting a newer success, a month rollover while taps were pending, an export racing a view change. Moving the queue into a plain module with per-key sequence numbers made it testable.
- **Wrong local environment at first.** I reached for a fresh local Supabase stack before noticing the repo already has `docker-compose.yml` for exactly this. It runs against prod data, and is now written down in operations.md.

## Review findings
Three review rounds (the cap): code, security, test and product. Every blocking finding was fixed.
- An older failed write reverted a newer successful count. Fixed with per-key sequence numbers in `mealSaveQueue`.
- The error banner stayed up after a later success. Fixed: the banner clears when a save for that name succeeds.
- Taps after a month rollover went to the wrong month. Fixed: pending saves are sent before the switch, and the screen moves to the new month when the app becomes visible again.
- `deleted_at` came from the client clock. Fixed: the DB stamps it, and un-delete is refused.
- Renames were lost on Done; the spinner never ended with no site; add-name raced the reload. Fixed.
- Export ambiguity: the button now names the month, the file title says "Meal vouchers", and duplicate names are merged.
- **Open (optional):**
  - a rollover during an export can mismatch the file;
  - MonthNav is not disabled while a name is being added;
  - rollover is only checked when the app becomes visible again;
  - homoglyph duplicates (Latin "A" vs Cyrillic "А") aren't caught;
  - there is no lower bound on `month`;
  - the hide-time flush can lose taps if the OS kills the app.

## Lessons
| Lesson | Promoted to | Where |
|---|---|---|
| PostgREST upserts send every column, so column grants don't protect key columns. Use a BEFORE UPDATE guard trigger. | rule | `.claude/rules/migrations.md` |
| Raw invisible characters in SQL get silently stripped and can't be matched by verify scripts, and agent file tools turn `\u` into raw characters. Write them as escapes. | check | `web/src/lib/sqlInvisibleChars.test.ts` (0043 grandfathered) |
| A throwaway Postgres + Supabase stub + PostgREST in Docker checks a migration and the client's real queries before the user applies it. | rule | `.claude/rules/migrations.md` |
| Debounced save and queue logic left inside a page is untested (no DOM test environment). Put it in a `lib/` module. | rule | `.claude/rules/web-ui.md` |
| Look for the repo's own local stack (`docker-compose.yml`) before building one; it points at prod data. | rule | `docs/architecture/operations.md` §8 |
| The DoD asks for e2e tests but there is no harness (repeat). | none (still needs a decision on adding Playwright) | `docs/architecture/operations.md` open threads |
