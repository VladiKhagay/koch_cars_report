# Data model

Tables, per-migration behaviour, deploy/rollback order and roles. Former `CONTEXT.md` §4. Security reasoning per migration: [`SECURITY-NOTES.md`](../security/SECURITY-NOTES.md).

## 4. Data model

```
sites(id, name, active,   -- active false = disabled (0041)
      vin_rule, plate_rule) -- required|optional for new jobs (0042)
users(id, auth_id, name, role[worker|manager|admin], site_id, active)
services(id, catalog_number (not unique, 0017), name_en, name_ru, worker_price,
         active, sort_order, deleted_at)
jobs(id, site_id, worker_id, created_at, plate, vin, brand,
     service_id,            -- DEPRECATED (0033): first service at creation
     worker_price,          -- sum of the job's job_services lines, by trigger
     worker_note, manager_note, billing_code,
     locked_at,             -- created_at + 15 min
     duplicate_of_job_id,   -- soft flag, nullable
     deleted_at)
job_services(job_id, service_id, worker_price, created_at)   -- PK (job, service), >= 1 per job
job_service_client_prices(job_id, service_id, unit_price, total_price)  -- admin/Carasso
job_client_prices(job_id, unit_price, total_price)  -- per-job sum, NULL if any line unpriced
app_settings(key, value)  -- admin switches: hide_worker_names, hide_client_prices (0038); customer_report_config
photos(id, job_id, kind[plate|vin|extra_1..5|video], r2_key, expires_at,
       removed_at)            -- tombstone (0034): slot removed by a manager/admin
audit_log(id, job_id, user_id, action, changes_jsonb, at)   -- trigger-written (0034)
meal_roster(id, site_id, name, created_at, deleted_at)  -- per-site voucher names, soft delete (0044)
meal_counts(roster_id, month, count)   -- PK (roster_id, month); month = the 1st, 0..999 (0044)
meal_audit(id, site_id, roster_id, month, user_id, action, changes, at)  -- trigger-written, SQL editor only (0044)
```

**Sites: rename, disable, delete (0041).** Everything refers to a site by id,
so an admin's rename fixes a typo everywhere, history and exports included;
the name stays unique. A site that was used cannot be deleted (every FK to
`sites` is NO ACTION, so the delete fails with 23503) because that would lose
or orphan history. Instead an admin **disables** it (`sites.active = false`):
`jobs_insert` refuses new jobs there (42501, also through `create_job`), and the
new-job, user and invite pickers and the default site scope skip it
(`pickableSites` / `startSiteId` in `useSiteScope.ts`). History, the Jobs
filter, stats and exports still list it, and users assigned to it keep their
access. An unused site (no jobs, users or viewer links) can be deleted.
Limitations: moving an existing job INTO a disabled site is blocked only in the
UI (its edit pickers offer enabled sites plus the job's own), not by the
database; and an offline job queued before the site was disabled fails with
42501 when it syncs (it stays in the queue as needing attention, with a
translated reason since 0042).

**Several services per job (0033).** 0005 collapsed jobs to one service; the
yard then logged cars that got a wash *and* a polish, so 0033 brought
`job_services` back with the snapshot moved onto each line. Each service once
per job, at least one (trigger). A line's `worker_price` is a *snapshot*, not a
live lookup — re-pricing a service must not rewrite what last month's exports
said — stamped from the catalog by a trigger for every signed-in caller, never
taken from the client, because RLS is row-level and cannot stop a worker from
PATCHing their own pay during the 15-minute edit window. Only an admin may
change a line's pay afterwards. A service added later takes the price of the
day; lines already on the job keep theirs. `jobs.worker_price` stays as the
sum (trigger), so the 0019 share columns, payroll and stats keep their meaning.
Client prices follow the same pattern per line; `job_client_prices` is their
per-job sum, so `jobs_carasso` reads it unchanged.

Writes go through two security-invoker RPCs: `create_job(...)` (the job and all
its services in one call, so an offline retry never lands half a car) and
`set_job_services(job, ids)` (insert first, then delete; refused with 42501
once the job is not editable). Per-service figures come from
`job_service_lines`, which splits each person's share across lines (last line
takes the remainder, so lines add up to the share exactly). `job_daily_stats`
is now per service — summed without a service filter it counts a two-service
job twice — and `job_daily_totals` is per job for job/car counts and pay.

`jobs.service_id` is **deprecated**, kept only for builds still in the field:
an old-build insert seeds the first line, and an old-build change of it
*replaces the job's services with that one service*. New code must not write
it. Drop it in a later migration once no old build can be running.

**Deploy order: 0033 -> web. Rollback: web only; 0033 is roll-forward only.**
0033 alone keeps the previous web build working. Until the new web is live, two
old-build admin actions stop sticking: a per-job pay override on
`jobs.worker_price` (now always the line sum) and a direct `job_client_prices`
edit (recomputed on the next line change). Never drop `job_services` while any
job has more than one service — that is the 0005 data loss again. Run
`supabase/verify_0033.sql` (read-only) after applying.

**Manager/admin full edit and audit (0034).** Managers (own site) and admins
edit every job field and every media slot at any age; workers keep the
15-minute window and column guard (and, from 0035, edit their own media inside
that window, below). Two decisions:

- *Remove is a tombstone*, `photos.removed_at`, not a row delete: the R2
  object is left to the 60-day lifecycle (no hard deletes from the app), the
  row keeps the slot's unique `(job_id, kind)` so re-adding is an update, and
  history keeps what was there. Because the object outlives the removal, the
  Worker's GET `/photo` asks `can_view_photo(job, kind)` (= `can_view_job` and
  the slot not tombstoned) instead of `can_view_job`. Readers of `photos` must
  filter `removed_at is null`. Replace is an upsert without `ignoreDuplicates`
  (an update of the live row); `photos_guard_update` pins id/job/kind/R2 key and
  restarts `expires_at` on a live row (the overwrite restarts the lifecycle).
  Workers update `photos` only through 0035's bounded branch (below).
- *Audit is written by the database*, not the client. The old
  `recordAudit` insert was best-effort (any failure silently dropped the row),
  forgeable, and impossible after a manager moved a job off their site. Now
  AFTER security-definer triggers on `jobs`, `job_billing`, `job_services`,
  `job_service_client_prices` and `photos` log every manager/admin change as
  `changes = {field: {from, to}}` (actions `update`, `soft_delete`,
  `restore`, `media_add`, `media_replace`, `media_remove`,
  `client_price_update`), inside the same transaction as the row change: if
  the audit write fails, that save fails. (A media replace writes R2 before
  the row, so a failed row write can leave new bytes live without an audit
  row; see SECURITY-NOTES §6.) Worker edits and the trusted context are not
  audited. `audit_log_insert` is dropped. `audit_log_select` hides
  `client_price_update` rows (and legacy rows carrying `unit_price` /
  `total_price`) from managers: client prices stay admin-only.

A manager/admin cannot move a job date more than 5 minutes into the future
(`jobs_guard_date`): it would hold the worker's 7-day video window open.

The duplicate flag (0029) also re-runs when a manager/admin changes plate, VIN
or the date, matching only *earlier* jobs. Soft, never blocks.

**Deploy order: 0034 -> Worker -> web. Rollback: web -> Worker -> migration.**
The old web keeps working on 0034 (its `recordAudit` inserts fail silently
while the triggers log). A Worker before 0034 403s every photo view. Run
`supabase/verify_0034.sql` (read-only) after applying.

**Worker media edit (0035).** In My Jobs, the worker's own job (submitter,
never a co-worker) shows its photos and video in the edit panel; while the
15-minute window is open the worker adds, replaces and removes extra photos
1-5 and the video, and replaces (never removes) plate and VIN. Same
`JobMedia` component and `setMedia`/`removeMedia` calls as managers, with
`alwaysManage` (no toggle) and `keepSlots={['plate','vin']}`; changes save at
once, apart from Save/Cancel. Workers are no longer insert-only on `photos`:
`photos_update` has a worker branch bounded by `worker_id`, `locked_at >
now()` and `deleted_at is null`, and its WITH CHECK refuses a worker's
plate/VIN tombstone, so the rule is the database's, not the UI's.
`photos_insert` refuses an already-removed row, and every worker branch of
`can_write_photo` now needs a live job. Worker media changes are not audited (no Edit
history for workers either). While the offline queue holds any entry for the job
(photos or video, sending or failed `needsAttention`) the panel shows a note
instead of controls: a manual change would race the queue's upload of the same
slot, and a later Retry re-uploads the originals over a manual replace. The
worker waits, or uses Retry/Discard on the queued card. While a media change
uploads (from the pick, downscale included), everything that would unmount the
panel is held: Save/Cancel, Edit on other rows, paging, sort and the filters.
A refusal (Worker 403, 42501, zero rows) reads as "the window closed, the
change may not have been saved", and is still shown if the window shut
mid-upload.

**Deploy order: 0035 -> web (no Worker change). Rollback: web -> 0035 down**
(commented in the migration header). Run `supabase/verify_0035.sql`.

**VIN required, plate optional (0036).** Every job has a VIN (`jobs.vin NOT
NULL`); the plate is NULL when the car has none. New Job and Job Detail block
an empty or malformed VIN; `submitJob` refuses a VIN-less payload before
`create_job` (a queued retry that already has its `jobId` still uploads its
photos), and 23502 is a permanent error. My Jobs searches plate and VIN.

**Deploy order: 0036 -> web. Rollback: web only; 0036 down is commented.**

**Per-site VIN / plate rules (0042, supersedes 0036's "VIN always").** Each
site has `vin_rule` and `plate_rule` (`required` | `optional`; defaults VIN
required, plate optional, so nothing changed until an admin edits a site).
`jobs_insert` checks them (blank or whitespace counts as missing) and also
requires a plate or a VIN; `jobs_plate_or_vin_chk` keeps every row, edits
included, with one of them. New Job reads the rules of the site the job goes
to (`siteRules` in `workerJobs.ts`; unknown site = the defaults, VIN required
and plate optional) for required markers and problems (`vehicleProblems`); the
VIN photo is required iff the VIN is. The database is authoritative: a job it
refuses (e.g. plate-required at a site the form did not know) becomes a
translated, permanent queue entry. Rules bind new jobs only: Job Detail checks formats and "plate or
VIN" (`normalizeVehicle().missingVehicle`), not the site's current rules. When
`create_job` fails with 42501, `submitJob` reads the site once and, if it
explains the refusal, throws `InvalidJobError('site-disabled' |
'site-needs-vin' | 'site-needs-plate')`; that code becomes the queue entry's
`lastError` and `QueuedJobs` shows it translated. Permanent either way.

**Deploy order: 0042 -> web. Rollback: web -> 0042 down** (refuses while any
job has a NULL or blank VIN).

**Who moves a job to another site (0043, supersedes 0019's manager move).**
`jobs_guard_site` (BEFORE UPDATE, security definer) raises 42501 on a
`site_id` change unless the caller is an active admin (any job, any site,
disabled or stricter-rules destination included), or the job's worker inside
its 15-minute window moving it to an active site whose VIN/plate rules it
meets (what logging it there would need; the wrong-site fix in My Jobs).
Managers cannot move jobs. An unchanged `site_id` (both edit forms always
send it) passes; no-JWT callers (service role, SQL editor) are not
restricted. Job Detail shows the site picker to admins only; My Jobs keeps the
worker's. Logging a new job at any active site is unchanged.

**Deploy order: 0043 -> web. Rollback: 0043 down** (commented). On 0043 the
old web still offers managers the picker; a move then fails at the final jobs
update, after billing/services/lines in the same save were written.

**Partial plate/VIN lookup (0037).** Car lookup finds any job whose VIN, or
plate, contains the query. `lookup_vehicle` normalises server-side (upper
case, `[A-Z0-9]` only, 4..17 characters, raw input over 64 returns nothing);
digits match plate or VIN, anything with a letter matches the VIN only. Plain
parameterised plpgsql, LIKE metacharacters escaped anyway; trigram GIN
indexes keep it an index scan. The web mirrors the rule (`lookupQuery` in
`lib/search.ts`): Search stays disabled under 4 characters, one RPC per press.
This reverses 0018's exact-match-only stance (see SECURITY-NOTES §8 for the
accepted enumeration trade-off and its bounds). Since 0045 each row also says who
worked on the car (below).

**Deploy order: 0037 -> web. Rollback: web -> 0037 down** (commented in the
migration header; keeps `pg_trgm`). Once 0045 is live, run the 0045 down
first: 0037 down is `create or replace`, which cannot drop the `crew` column.
Run `supabase/verify_0037.sql`.

**Hide client prices from viewers (0038).** A second admin switch on Settings,
next to worker names: while on, Carasso gets no client prices from either
price table (RLS) or from `jobs_carasso` (NULLs; admin unaffected), the Job
details price card goes, and the price columns leave its exports. Default off
(today's behaviour); a missing key row also reads as off, a failed settings
read as on.

**Deploy order: 0038 -> web -> then turn the switch on. Rollback: web -> 0038
down** (commented at the end of the migration). Run `supabase/verify_0038.sql`;
behaviour in `supabase/scenarios_0038.sql` (branch DB only).

**Managers and admins submit jobs (0040).** `/new` is open to managers and
admins (secondary nav, and a "New job" button on Jobs); their landing page and
the phone tab bar are unchanged. The form adds a required Worker field: pick a
real worker (manager: active workers of their own site, job at their own site;
admin: any active worker, any site) and the job is simply that worker's —
their pay, My Stats and 15-minute edit window; or type a name for someone
without an account, and the job is the submitter's with `jobs.worker_label`
set. A `create_on_behalf` audit row records who submitted for whom.

**Deploy order: 0040 -> web. The web must not ship first:** `submitJob` always
sends `p_worker_label`, which the old 9-arg `create_job` does not have (the old
web against the new function is fine — the argument defaults to null).
**Rollback: web -> 0040 down** (commented at the end of the migration). The
down loses every label (those jobs then count as the submitter's own pay) and
keeps the `list_staff` fix. Run `supabase/verify_0040.sql`; behaviour in
`supabase/scenarios_0040.sql` (branch DB only).

**Meal vouchers (0044).** Each site keeps a roster of free-text names (not
app users) and a voucher count per name per month, exported at month end for
accounting (`/meals`; `web/src/lib/meals.ts`). Names: 1..60 characters, the
`jobs.worker_label` character rules, no leading/trailing whitespace (NBSP and
the other spaces JS `trim()` strips), unique among a site's live names
case-insensitively (23505). Delete is soft, stamped `now()` by the guard
(a client-sent time is ignored); a deleted name is never restored or re-dated
(22023) — typing it again adds a fresh row, and old counts stay on the old id.
A rename changes past months (typo fix). Counts: one row per name per month
(no row = 0), month the 1st, 0..999; a month after the current Israel-time
month is refused for signed-in callers (22023); `roster_id`/`month` never
change on UPDATE (22023); past months stay editable (no lock). A deleted name
shows in a month only where its count is above 0. Every manager/admin change
goes to `meal_audit` (who, when, `{col: {from, to}}`) by trigger; it has no
policy or grant, so it is read in the SQL editor. RLS: admin any site, manager
own site, nobody else; no DELETE for anyone. Every FK to `sites` stays NO
ACTION, so a site with roster or audit rows cannot be deleted (disable it).
Last write wins on a count.

**Deploy order: 0044 -> web** (the old web never reads these tables).
**Rollback: redeploy the previous web and KEEP the tables** (accounting data
and its audit). The commented DOWN is only for a database with no real data.
Run `supabase/verify_0044.sql`; behaviour in `supabase/scenarios_0044.sql`
(branch DB only).

**Who worked on the car, in Car lookup (0045).** `lookup_vehicle` gains a
trailing `crew` column: the credited worker, then the co-workers, full names,
comma-separated, for every match at every site. Same rule as
`jobs_carasso.crew` (0040): a labelled job shows the label, never the
manager/admin who owns the row; an on-behalf job shows the worker; blank
names drop out and names are shown trimmed (`jobs_carasso.crew` shows them as
stored), deactivated users still show, an id with no `users` row is
skipped, NULL when nobody is named. Co-workers come in stored order
(`jobs_guard_coworkers` de-duplicates), not pick order. The settings switch
`hide_worker_names` is Carasso-only and does not apply here. Still never
email, ids, pay, notes, billing code or price. Reverses 0018/0037's "never the
worker" (accepted risk: SECURITY-NOTES §15). The web shows "Worked by" under
the car line, only when `crew` is non-blank (`crewLine` in `lib/search.ts`).

**Deploy order: 0045 -> web** (either order works: the old web ignores the
column, the new web hides the line without it). **Rollback: 0045 down**
(commented in the header; restores the 0037 body and grants). If PostgREST
doesn't return `crew` right away: `notify pgrst, 'reload schema';`. Run
`supabase/verify_0045.sql` (and `verify_0037.sql`, still all ok); behaviour
in `supabase/scenarios_0045.sql` (branch DB only).

**Advisor cleanup (0046).** Clears the Supabase advisor warnings with no
change for any role. `users_select` calls `(select auth.uid())` once per
query. The `FOR ALL` admin write policies on `sites`, `users`, `user_sites`,
`job_client_prices` and `job_service_client_prices` are now `<table>_insert`,
`_update` and `_delete` with the same admin-only expression; on the two price
tables the admin read moved into the `*_carasso` SELECT policy
(`admin or (carasso, own sites, unless hide_client_prices)`), names kept.
EXECUTE on every trigger function in `public` is revoked from `PUBLIC`,
`anon` and `authenticated` (Postgres checks it only at `CREATE TRIGGER`, so
triggers fire as before). `set_updated_at`, `photos_stamp_video_expiry`,
`photos_guard_update` and `audit_diff` get `search_path = public`.
`current_app_user()` kept its `PUBLIC` grant here; 0047 removes it.
**Deploy order: 0046 only; web and Worker unaffected.** **Rollback: 0046 down**
(commented in the header; restores the 0045 policies and the live ACLs; run
the 0038 down, if ever, only after it). Run `supabase/verify_0046.sql` (and
`verify_0038/0041/0042/0044/0045`, still all ok; 0041/0042 accept either
policy shape); behaviour in `supabase/scenarios_0046.sql` (branch DB only:
part A prints a role × table × operation matrix that must be identical on a
0045 and a 0046 database; part C fires the trigger paths as normal roles).

**current_app_user() revoke (0047).** EXECUTE on `current_app_user()` is
granted explicitly to `authenticated` and `service_role`, then revoked from
`PUBLIC` and `anon` (0010 revoked only `anon`; Supabase's `PUBLIC` grant kept
it callable). No function in `public` is anon-executable any more. Only anon
(no user JWT) changes: reads and writes on tables whose policies call it
(`users`, `jobs`, `photos`, `services`, the security-invoker views) go from
`200 []` / 0 rows to `401` (42501). Signed-in roles, owner-rights RPCs and
triggers are unchanged. **Deploy order: 0047 only; web and Worker
unaffected.** **Rollback:** `grant execute on function
public.current_app_user() to public;` (in the header). Run
`supabase/verify_0047.sql`; behaviour in `supabase/scenarios_0047.sql`
(branch DB only).

**Worker note in the customer report (0048).** `update_customer_report_config()`
accepts one more column key, `worker_note`; `worker_price` and `manager_note`
stay rejected. No data access changes: `jobs_manager` and `jobs_carasso` already
returned the note to every role that exports. The stored layout is not touched,
so the column is off by default; an admin turns it on for everyone, any
exporter for their own download. The key list must equal
`CUSTOMER_COLUMNS` in `web/src/lib/reportConfig.ts` (`reportConfig.test.ts`
checks it against the newest migration). **Deploy order: 0048 -> web** (the new
web sends the key on every layout save). **Rollback: web first, then the 0048
down** (commented in the header). Run `supabase/verify_0048.sql`; behaviour in
`supabase/scenarios_0048.sql` (branch DB only).

**Correcting a typed worker name (0049).** Job Detail lets a manager/admin
rename `jobs.worker_label` on a job that has one. `jobs_guard_worker_label()`
still refuses adding a label to an unlabelled job (it would remove the owner's
pay) and still clears it on reassignment; the web never sends a blank name.
**Deploy order: 0049 -> web** (0040 refuses the rename). **Rollback: web first,
then the 0049 down** (commented in the header). Run `supabase/verify_0049.sql`;
behaviour in `supabase/scenarios_0049.sql` (branch DB only).

Deletion is always soft (`deleted_at`). Hard `DELETE` on `services` is granted
to **nobody** — historical jobs must keep resolving their service references.

### Roles
- **worker** — creates jobs at their own site; edits/deletes their own job,
  and its photos/video (plate/VIN replace only — 0035), within 15 min; sees
  only their own rows. Cannot see billing codes.
- **manager** — everything within their own site: view/search/edit jobs (every
  field, including plate, VIN, brand, worker note and date, at any age — 0034;
  not the site: only an admin moves a job, 0043),
  add/replace/remove media, read the job's edit history, fill billing codes, view photos, export, analytics, manage services, activate and
  deactivate *worker-role* users at their site. Can submit jobs (0040): as
  themselves at any site, under a typed name at their own site, or for an
  active worker of their own site at their own site. Keeps their site's
  meal-voucher roster and monthly counts (0044).
- **admin** — all sites, plus user/site management and invitations; moves any
  job to any site (0043; a worker only their own, in the window, 0043). Can submit
  jobs for any active worker or under a typed name, at any site (0040). Meal
  vouchers at any site, plus the all-sites export (0044). Workers and Carasso
  have no meal access.

All of it enforced by RLS policies and `security definer` RPCs, not by the UI.
