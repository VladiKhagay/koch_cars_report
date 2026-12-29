# All jobs: find deleted jobs to restore

- **Shipped:** 2026-12-30 · PR [#42](https://github.com/VladiKhagay/koch_cars_report/pull/42) (`82c6f4f`) · Migration: none

## Goal and AC
Let an admin find a deleted job on All jobs and restore it. Before, restoring needed the job's direct link.

- AC-1 An admin-only "Deleted jobs only" checkbox (`?deleted=1`) lists only soft-deleted jobs, with search, filters and paging: verified (unit test for the filter; browser, 4 real deleted jobs. Combining it with search and paging: by code only).
- AC-2 Deleted rows are marked and a banner says how to restore: verified (browser, Hebrew, desktop and phone widths).
- AC-3 Managers and Carasso see the same list as before, whatever the URL says: verified (`deletedScope` unit test; not tried with those logins).
- AC-4 The view survives opening a job and Back, and Clear filters resets it: verified (browser).
- AC-5 Deleted rows offer no duplicate "Delete this copy" and no reservation number editing: verified (browser for editing, code for the duplicate action).
- AC-6 en/ru/he copy: present in all three; only Hebrew was looked at on screen.

The maintainer tested it on the local Docker stack. Restore itself is the existing Job Detail action, unchanged.

## What happened
- Chose a separate list over mixing deleted jobs in: mixed rows would skew the counts and invite work on a deleted job. Rows are marked as well.
- No database change: `jobs_manager` already returns deleted jobs and RLS lets an admin read them. Only the page's own filter hid them.
- The local Docker Worker did not start: since the wrangler update in #33, workerd needs system CA certificates and the slim Node image has none. CI and production were unaffected, so nobody noticed until the stack was next used. The container now installs them at startup.
- #41 and #42 merged 34 seconds apart and their web deploys overlapped. The newer one finished last by luck (25 seconds later); the other order would have left the older version live with both runs green.

## Review findings
No blocking findings (code review twice, the second on the committed branch; security review of the feature diff).

- Hebrew badge had the wrong gender: fixed.
- The badge's column can be scrolled out of view: the plate is struck through too.
- The admin-only rule had no test: moved to `deletedScope()` in `jobsGrid.ts` and tested.
- Left: on a deleted job with no plate the strike-through is hard to see (badge and banner remain).
- Left: typed worker names found only on deleted jobs are not in the worker filter; plate/VIN search finds those jobs.

## Lessons
| Lesson | Promoted to | Where |
|---|---|---|
| Two quick merges start overlapping deploys, and the older can finish last and stay live. Deploys must queue. | check | `concurrency` in `deploy-web.yml` and `deploy-worker.yml` |
| CI does not run the Docker stack, so a tool update can break it unnoticed. Start it after updating wrangler, Vite or the Node image. | rule | [operations](../architecture/operations.md) §8 |
