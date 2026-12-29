# All jobs worker filter: admins at every site and typed names

- **Shipped:** 2026-12-29 · [#39](https://github.com/VladiKhagay/koch_cars_report/pull/39) `2873416` · Migration: none
- **Brief:** none (kept in the conversation)

## Goal and AC
An admin could not find jobs another admin had logged under a typed worker name (`worker_label`, 0040). The job belongs to the submitting admin, but the Worker filter listed only the selected site's users, so an admin from another site was missing.

"Browser" below means signed in as an admin, on real data.

- AC-1 (a site's people plus every admin; everyone for all sites). **Verified:** unit test for both queries, browser for one site.
- AC-2 (picking an admin also finds the typed-name jobs they logged). **Verified:** browser; counts matched the database.
- AC-3 (typed names in a "No account" group, matched exactly). **Verified:** unit tests, browser.
- AC-4 (rows show who logged the job). **Verified:** unit test, browser.
- AC-5 (filter kept in the URL, page reset, a pick from another site stays visible). **Verified:** unit tests for the URL parsing, browser for the rest.
- AC-6 (no change for Carasso). **Verified by code reading only**, not signed in as Carasso.
- AC-7 (en, he, ru; no migration). **Verified:** locale parity test, browser.
- Manager view: code reading only, not signed in as a manager.

## What happened
- A workaround existed all along: with "All sites" selected the filter already listed every admin.
- "logged by <admin>" first sat inline after the name. It passed two reviews and every test, then wrapped on real data and made those rows 99px tall instead of 43. On its own non-wrapping line it squeezed the Service column instead; widening the staff table by 4rem fixed both.
- Starting the preview from the worktree served the main folder's code: the launch config that ran points at `car-prep-tracker/web`. Checking the server's working directory caught it before any testing.
- The worktree needed its own `npm ci` and a link to the main folder's `web/.env.local`.
- Five commits landed on `main` meanwhile. The rebase was clean, as the earlier `git apply --check` of the other worktrees' diffs had suggested.

## Review findings
Nothing blocking from the code review (three rounds) or the security review.
- Fixed: no tests for the two option queries; admins loaded the option lists twice on first open; the site id went into a PostgREST `or` string unchecked; the URL name accepted invisible characters.
- Open (optional):
  - a manager's option lists still load twice on first open;
  - a link to an unknown user id shows "All workers" over a filtered list (as before);
  - a typed name with certain invisible characters is listed, but picking it applies no filter.

Two spellings of one name are two entries, by design. A "submitted by" filter for jobs logged for workers *with* accounts was left out; only `audit_log` knows that submitter.

## Lessons
| Lesson | Promoted to | Where |
|---|---|---|
| A filter's option list must include everyone who can own a row in that scope, not only the people based there | rule + check | `.claude/rules/web-ui.md`; `web/src/lib/filterOptions.test.ts` |
| Text added to a table cell changes the other columns too. Tests can't see it: compare row heights in a browser with real data | rule | `.claude/rules/web-ui.md` |
| A preview started from a worktree can serve another folder's code. Confirm the server's folder before testing | rule | [operations](../architecture/operations.md) §8 |
