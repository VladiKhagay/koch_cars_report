# Operations

Deploy gotchas and open threads. Former `CONTEXT.md` §8–9. Setup and deploy runbook: [`README.md`](../../README.md).

## 8. Operational gotchas

- **The frontend Cloudflare project was originally a one-time upload, not
  Git-connected**, so pushing to `main` did not deploy it. That is what
  `web/wrangler.toml` + `deploy-web.yml` fix. If the production site "remains as
  it was" after a push, check the workflow ran.
- **Build-time env vars go under Settings → Build → Build variables and
  secrets**, not the runtime "Variables & Secrets" section. A static-assets
  Workers project rejects runtime variables outright ("Variables cannot be added
  to a Worker that only has static assets").
- `VITE_*` variables are baked in at build time: `VITE_SUPABASE_URL`,
  `VITE_SUPABASE_ANON_KEY`, `VITE_WORKER_URL`.
- R2 requires a one-time enablement in the Cloudflare dashboard (error 10042
  until then).
- Migrations are applied by hand in the Supabase SQL editor. There is no
  migration runner — check what is actually applied before assuming.
- **Local stack:** `docker compose up -d` from `car-prep-tracker/` runs this
  checkout's web (localhost:5173) and Worker (localhost:8787) against the
  Supabase project in `web/.env.local`, which is **production data**: anything
  entered there is real. Stop it with `docker compose down` from the same folder.
  CI does not run this stack: after updating wrangler, Vite or the Node image,
  start it and check `docker compose logs worker` says `Ready` (a wrangler
  update once broke it unnoticed).
- **Previewing a git worktree:** the launch config `car-prep-web` can serve the
  main folder's `web/`, not the worktree's. Run `npm run dev` in the worktree's
  own `web/` (it needs `npm ci` and a link to the main folder's `web/.env.local`)
  and confirm the folder with `lsof -a -p <pid> -d cwd` before testing. This is
  production data too.
- **Two sessions, one folder.** Another session can switch the main folder's
  branch under you: check `git status -sb` before committing or starting a stack.
  To test a branch while the stack on 5173 is in use, run a second one from a
  worktree: a copy of `docker-compose.yml` with other host ports, its own
  `-p <name>`, and `ALLOWED_ORIGINS` / `VITE_WORKER_URL` set to those ports.
- **Workers AI cost.** The $5 Workers plan includes 10k neurons per day (no
  carry-over), then $0.011 per 1k. The free plan is not an option: Worker CPU
  p99 is 40–130ms against its 10ms limit. Estimate from jobs per day ×
  neurons per job (~100 since 2026-12-07: two Moondream detects ~20 each, two
  Scout reads ~27–32), not per-call averages. Check per model and day in the
  dashboard (AI → Workers AI), or via GraphQL `aiInferenceAdaptiveGroups` with
  an Account Analytics: Read token. The `OCR read … ok/unreadable` lines are in
  Workers Logs (that token cannot read them).

---

## 9. Known open threads

- OCR: `workerApi.ts` does detect (Moondream) → 768px crop → read (Llama 4
  Scout), with an enhanced and a whole-photo retry on an empty read. Setting
  `OCR_MODEL` in `wrangler.toml` [vars] rolls the read back to Moondream.
  Read accuracy (`ok`/`unreadable` ratio, saved VINs failing the checksum) has
  not been re-measured since 2026-12-04; the 10 saved `LNNBD…` VINs are likely
  misreads of `LNNBB…` and were not corrected.
- Migration `0004` has not been confirmed as applied to the live database.
- The redesign has not been visually verified by the assistant — browser tooling
  against localhost is blocked in this environment. Visual confirmation is the
  user's.
- No e2e harness exists, so the story DoD's "e2e tests pass" can't be met. Adding one (e.g. Playwright) is a new dependency: needs a decision.
