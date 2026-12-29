# Lessons

Distilled from shipped tasks and past incidents. Read before planning. Each lesson says what it became; "prose only" lessons are candidates to turn into a check.
Seeded 2026-11-24 from incidents recorded in the former `CONTEXT.md` and `SECURITY-AUDIT.md`.

| # | Lesson | Promoted to | Where |
|---|---|---|---|
| 1 | Silent fallbacks hide outages: OCR swallowed errors, so the Gemini 404 went unnoticed. When a "best effort" path stops working, nothing visibly breaks. | ADR | [ADR-0003](../decisions/0003-ocr-on-workers-ai.md); check with `wrangler tail` (prose only: no alert) |
| 2 | Collapsing a one-to-many table loses data (0005 dropped `job_services`; 0033 had to rebuild it). Never drop a table that may hold more than one row per parent. | rule | `.claude/rules/migrations.md`; `verify_0033.sql` |
| 3 | A half-applied redesign gets judged as the old design (8 screens still used old classes). Finish UI migrations across every screen. | ADR | [ADR-0006](../decisions/0006-design-language.md) |
| 4 | A label that is also an action locks people out (Active badge doubled as deactivate). | rule | `.claude/rules/web-ui.md` (`Badge` is never an action) |
| 5 | Revoking a function from `public` does not revoke Supabase's explicit `anon` grant (N-1). | rule | `.claude/rules/migrations.md` |
| 6 | Client-echoed content types let an attacker serve HTML from our origin. Pin or sniff server-side. | rule + check | `.claude/rules/worker.md`; worker upload tests |
| 7 | Pushing to `main` didn't deploy the frontend (one-time upload project). If prod "remains as it was", check the workflow ran. | none (fixed by `deploy-web.yml`) | [operations](../architecture/operations.md) |
| 8 | Migrations are applied by hand; never assume one is live. | rule | `.claude/rules/migrations.md`; [operations](../architecture/operations.md) |
| 9 | Client-sent prices can be PATCHed by a worker inside the edit window; RLS is row-level, not column-level. Stamp prices by trigger. | rule | `.claude/rules/migrations.md` |
| 10 | `.overlaps(col, [])` matches nothing: an "empty = all" filter must skip it. Use `applyJobFilters`. | check | `web/src/lib/jobs.test.ts` |
| 11 | Client-side re-sums of prices follow the DB NULL-if-any rule and add in cents (`toCents`/`fromCents`). | check | `web/src/pages/pageLogic.test.ts` |
| 12 | One `cached()` key, one loader: different query shapes under one key poison each other. | rule | `.claude/rules/web-ui.md` |
| 13 | Edits after the independent review ship unreviewed; re-review the committed branch before merge. | rule | `.claude/skills/engineer/SKILL.md` (Phase E) |
| 14 | PostgREST upserts send every column, so column grants don't protect key columns; guard them with a BEFORE UPDATE trigger (0044). | rule | `.claude/rules/migrations.md` |
| 15 | Raw invisible characters in SQL get stripped silently and defeat verify scripts (0044); agent file tools also turn `\u` into raw characters. | check | `web/src/lib/sqlInvisibleChars.test.ts` |
| 16 | Try a migration and the client's real queries on a throwaway Postgres + PostgREST in Docker before handing it over. | rule | `.claude/rules/migrations.md` |
| 17 | Stateful save/queue logic inside a page is untested (no DOM test environment); keep it in a `lib/` module with unit tests. | rule | `.claude/rules/web-ui.md` |
| 18 | The repo's `docker-compose.yml` is the local stack, and it runs against prod data. | rule | [operations](../architecture/operations.md) §8 |
| 19 | CI's `wrangler deploy` overwrites dashboard-only Worker vars; config and rollback switches live in `wrangler.toml` `[vars]`. | rule | `.claude/rules/worker.md` |
| 20 | Measure OCR changes before shipping: replay stored photos (model, prompt, image size), then check neurons per job in analytics. The replay found the better model and a 34% cost cut. | rule | `.claude/rules/worker.md`; [journal](2026-12-11-ocr-scout-and-crop-size.md) |
| 21 | Vision models bill by image size; an upscale-only crop doubled the cost per read. Send the smallest image that still reads. | check | `web/src/lib/image.test.ts` (`cropOutputSize`) |
| 22 | The VIN check digit is not universal (EU makers skip it): a failure is advisory, never "wrong VIN". | rule + check | `.claude/rules/web-ui.md`; `web/src/lib/ocrNotices.test.ts` |
| 23 | Estimate AI cost from jobs per day against the daily free allowance, not per-call averages. | rule | [operations](../architecture/operations.md) §8 |
| 24 | Supabase grants EXECUTE to PUBLIC as well as `anon`; revoking only `anon` (0010) left `current_app_user` anon-callable. Revoke both and check with `aclexplode`. | rule + check | `.claude/rules/migrations.md`; `supabase/verify_0046.sql` |
| 25 | A throwaway-stack before/after diff proves nothing unless the stub's grants and policies match live at the base migration. | rule | `.claude/rules/migrations.md`; [journal](2026-12-29-db-advisor-cleanup.md) |
| 26 | Keyword checks on policy text pass wrong logic; assert behaviour in scenarios and prove each check with a mutant. | rule | `.claude/rules/migrations.md` |
| 27 | A report column key lives in two lists (`CUSTOMER_COLUMNS` and `update_customer_report_config()`); if they differ, every layout save fails. | check | `web/src/lib/reportConfig.test.ts` |
| 28 | The saved report layout is a default, not a gate: any exporter can tick any offered column. Restrict in `availableColumns()`, and don't document a default as a control. | rule | `.claude/rules/web-ui.md` |
| 29 | A filter's option list must include everyone who can own a row in that scope: admins log jobs at any site, so a site-only worker list hid them. | rule + check | `.claude/rules/web-ui.md`; `web/src/lib/filterOptions.test.ts` |
| 30 | Text added to a table cell also squeezes the other columns; it passed review and tests, then doubled row height on real data. Compare row heights in a browser. | rule | `.claude/rules/web-ui.md` |
| 31 | A preview started from a worktree can serve another folder's code. Confirm the server's folder before testing. | rule | [operations](../architecture/operations.md) §8 |
| 32 | Two quick merges start overlapping deploys, and the older can finish last and stay live. Deploys queue per project. | check | `concurrency` in `.github/workflows/deploy-web.yml`, `deploy-worker.yml` |
| 33 | CI does not run the Docker stack, so a wrangler update broke it unnoticed. Start it after tool updates. | rule | [operations](../architecture/operations.md) §8 |
| 34 | A column frozen by a trigger leaves typos unfixable: `worker_label` was "set only at insert" (0040) until 0049. Decide the correction path when freezing one. | rule | `.claude/rules/migrations.md` |
| 35 | A scenario that passes without its migration proves nothing (a rename from "Moshe" to "Moshe"). It must fail at the migration before. | check | `supabase/throwaway.sh` |
| 36 | Another session can switch the main folder's branch mid-task. Check it before acting, and test from a worktree on other ports. | rule | [operations](../architecture/operations.md) §8 |
