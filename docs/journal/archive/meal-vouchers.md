# Brief: Workers meal-voucher report

Status: shipped 2026-12-07 (PR #11, merge `65990a9`); migration 0044 applied and verified. Journal: `docs/journal/2026-12-07-meal-vouchers.md`.

## Goal
Each site's manager (and any admin) keeps a monthly count of meal vouchers per worker, including themselves, and exports it at month end for the accounting department.

## Decisions (from grilling)
1. **Separate roster.** A per-site list of free-text names, not linked to app users. Managers add themselves by name if they want to be on it.
2. **Soft delete.** A deleted name leaves the list and future months, but past months keep its counts. A rename changes past months too (it fixes a typo).
3. **Monthly grid entry.** One screen per site per month: every live roster name with a number field and +/−. The current month is the default, and past months can be opened and corrected. No entry = 0. No per-use dates.
4. **No month lock; audited.** Any past month can be edited. Every change (count, add, rename, delete) is recorded by the DB with who, when and old → new.
5. **Excel export.** Per site per month: Worker name and Vouchers columns, a total row, and the site and month in the title and filename. Admins also get an all-sites export with a Site column. Zero counts are left out of the file but shown on screen. No money amount. Export in en/ru/he as today.
6. **Access.** Managers see only their own site. Admins see any site via the site picker (ADR-0008). Workers and Carasso have no access. New "Meals" screen in the manager/admin nav (More on mobile). Enforced by RLS/RPC, not just the UI.
7. **Edge rules.**
   - Names: 1–60 characters, trimmed, with the same character rules as `jobs.worker_label`. Unique within a site among live names, case-insensitive. A deleted name can be added again as a fresh entry.
   - Counts: integers from 0 to 999 per worker per month.
   - Future months cannot be edited.
   - Disabled sites stay viewable, editable and exportable.
   - UI strings come in en/ru/he. Names are stored exactly as typed.

## Out of scope
Per-voucher date and time, money values, worker self-view, linking to user accounts, month locking, notifications.

## Acceptance criteria
- AC-1: A manager can add, rename and delete names on their own site's roster. An admin can do the same for any site.
- AC-2: A manager cannot read or write another site's roster or counts. Workers and Carasso can read or write none (RLS-enforced, with an SQL scenario test).
- AC-3: On the Meals screen, the current month shows every live name with its count (default 0). Setting or +/− a count saves it and reloads the same value.
- AC-4: Past months can be opened and edited. Future months are refused (UI and DB).
- AC-5: Deleting a name hides it from the roster and from months with no count for it, but a past month where it has a count still shows it (on screen and in the export).
- AC-6: The DB rejects a duplicate live name (case-insensitive) within a site, names outside 1–60 characters or with control/bidi characters, and counts outside 0–999.
- AC-7: Every roster or count change by a manager or admin is written to an audit trail by the DB (who, when, old → new).
- AC-8: The per-site monthly Excel export contains name and count rows with count > 0, plus a total row. The admin's all-sites export adds a Site column. Header text follows the export language (he/en, the same as today's exports via `ExportLangSelect`; scope note: "as today" means he/en, and a Russian export would be a separate change across all exports).
- AC-12: A hard DELETE on either table affects 0 rows for every role.
- AC-13: A soft-deleted name can be added again; its old counts stay on the old entry. Un-deleting is refused.
- AC-14: The month boundary follows Israel time (Asia/Jerusalem).
- AC-15: An admin reaches Meals on a phone through the Admin tabs.
- AC-16: A count's roster_id/month and a roster entry's site_id cannot be changed by UPDATE.
- AC-9: All new UI strings exist in en, ru and he (locales test passes).
- AC-10: The migration ships with a header giving deploy order and rollback, a `verify_00NN.sql`, `scenarios_00NN.sql`, data-model and SECURITY-NOTES updates, and anon EXECUTE revoked on new functions.
- AC-11: Web and Worker checks are green.
