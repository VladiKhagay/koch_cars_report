# OCR read model switch: Moondream → Llama 4 Scout (plan, not built)

Status: **plan**, 2026-11-30. Nothing below is implemented yet. Build goes through `/engineer`.

## 1. Rollback snapshot: the setup this replaces

Recorded 2026-11-30 so it can be restored exactly.

| What | Value |
|---|---|
| Git (main) | `9b7b094d860afcda595a74eb3515b0258eb1dead` |
| Live Worker version | `ee9f8b16-1e57-47cd-b851-b2f9bde35505` (deployed 2026-11-25T09:11Z) |
| Detect model | `@cf/moondream/moondream3.1-9B-A2B`, `task: 'detect'`, `max_objects: 5` |
| Read model | `@cf/moondream/moondream3.1-9B-A2B`, `task: 'query'`, `temperature: 0`, `max_tokens: 64`, `reasoning: false` |
| `OCR_MODEL` var | not set (code default is Moondream) |
| Prompts | `PROMPTS` in `worker/src/ocr.ts` at the commit above (plate: "as printed, keeping the dashes"; VIN: "through glass… never I, O or Q… best guess") |
| Client flow | `web/src/lib/workerApi.ts` `ocrPhoto`: detect on 1024px copy → crop original → read → enhanced read → full-frame read |
| Cost | ~130 neurons per job (Nov 1–29: ~104k neurons / 799 jobs) |

### Rollback options (fastest first)

1. **Config only, no code:** set the Worker var `OCR_MODEL = "@cf/moondream/moondream3.1-9B-A2B"` (dashboard → Worker → Settings → Variables, or `[vars]` in `wrangler.toml` + deploy). Works once step 2.1 below ships, because the handler keeps the Moondream request shape.
2. **Whole Worker:** `cd worker && npx wrangler rollback ee9f8b16-1e57-47cd-b851-b2f9bde35505`. Restores the exact pre-switch Worker; also reverts anything else deployed since.
3. **Code:** `git revert <switch commit>` and redeploy; or diff against `9b7b094`.

## 2. Evidence (2026-11-30 replay, 40 random jobs, stored 1920px photos, same crop pipeline)

| Read model | Plates exact | VINs exact | VIN empty | VIN wrong | ~neurons/read |
|---|---|---|---|---|---|
| Moondream (current) | 37/40 | 18/40 | 12 | 10 | ~20–25 |
| Mistral Small 3.1 24B | 39/40 | 22/40 | 0 | 18 | ~35 |
| **Llama 4 Scout 17B** | **40/40** | **26/40** | 1 | 13 | ~25 |

Moondream's plate errors were all dropped digits (`88481104` → `8841104`) that pass as 7-digit plates. Scout almost never returns empty, so more of its VIN misses are confident wrong values: the checksum flags ~70% of them. Harness and raw results: `ocr-eval/` (git-ignored, local only).

## 3. Plan

### 3.1 Worker (`worker/src/ocr.ts`)
- Read model default → `@cf/meta/llama-4-scout-17b-16e-instruct`. Detect stays on Moondream (only catalogue model with `detect`).
- Build the read request by model family: Moondream → `{ task: 'query', image, question }`; chat models → `{ messages: [{ role: 'user', content: [text prompt, image_url] }], max_tokens: 64, temperature: 0 }`; take the answer from `answer` or `response`. Keeps `OCR_MODEL` as the rollback switch.
- Prompts unchanged (the replay used them as is). `parseOcrAnswer` unchanged.
- Log the model id with the existing `OCR read … ok/unreadable` line, still no plate/VIN text.
- Tests (`ocr.test.ts`): request shape per model family, answer extraction from both response shapes, Moondream override still works.

### 3.2 Client: catch confident wrong reads (`web/src/pages/NewJob.tsx`)
- A VIN checksum warning already exists, yet wrong VINs were saved (16 of 375 checksum failures in the export). It also fires on correct VINs: European factories (Renault/Dacia `VF1`, `UU1`, `WJ1`) often don't use the check digit, while Chinese (`L…`) and Nissan UK (`SJN…`) VINs in our data almost always do. Israel gets EU-spec cars, but the factory decides, not the market.
- **Decided (user, 2026-12-01): option 3.**
  - Reword the existing warning everywhere (NewJob and JobDetail) from "wrong VIN" to neutral: "Couldn't verify this VIN, compare it with the car".
  - Only when the VIN was **auto-filled** by OCR and fails the checksum, show a stronger "compare with the photo" notice.
  - Never blocks (ADR-0003: OCR is an accelerator). No maker/WMI rules: `vin.ts` forbids inferring meaning from a VIN.
- Plate: when an auto-filled plate has 7 digits, show "check the plate, a digit may be missing". New copy in en/ru/he.

### 3.3 Docs
- New ADR-0009 (proposed): read model is Llama 4 Scout, detect stays Moondream, `OCR_MODEL` is the rollback switch. ADR-0003's decision (Workers AI, accelerator-not-dependency) still holds; mark its model line as superseded by 0009.
- Update `docs/architecture/overview.md` OCR section.

### 3.4 Before deploy
- Check Scout accepts a full-resolution original (the full-frame fallback sends up to ~4.5MB); the replay only used ≤1920px.
- Re-run the 40-job replay through the new `ocr.ts` code path (local harness) and match the numbers above.

### 3.5 After deploy (first week)
- Workers AI dashboard: neurons/day per model, expect ~130 per job or less.
- Workers logs: `ok` vs `unreadable` ratio for plate and VIN.
- Ask workers on one site whether VIN autofill improved; any regression → rollback option 1.

## 4. Open questions for the user
- Data fix: 10 saved VINs start `LNNBD…`; the models read `LNNBB…` with a valid checksum. Correct them in the database after checking photos?

## 5. Unrelated finding
`GEMINI_API_KEY` is still set as a Worker secret although ADR-0003 removed Gemini. Unused secret: candidate for `wrangler secret delete GEMINI_API_KEY` (needs the user's OK).

## 6. Brief and acceptance criteria (build started 2026-12-04, `/engineer`)

Goal: more accurate OCR reads, with an instant no-code rollback, and fewer false "wrong VIN" alarms.

Constraints: no deploy/commit/push without the user's OK; prompts unchanged; logs never contain plate/VIN text; detect stays Moondream; never block saving (ADR-0003); no WMI/maker rules (`vin.ts`).

- **AC-1** Default read model is `@cf/meta/llama-4-scout-17b-16e-instruct`; detect still uses Moondream.
- **AC-2** With `OCR_MODEL=@cf/moondream/moondream3.1-9B-A2B` the read request is byte-for-byte the current Moondream shape (`task: 'query'`, `question`, `reasoning: false`, `temperature: 0`, `max_tokens: 64`, `stream: false`). Any non-Moondream model gets the chat `messages` shape with the same prompt and image.
- **AC-3** The answer is taken from `answer` (Moondream) or `response` / OpenAI-style `choices[0].message.content` (chat models), then goes through the unchanged `parseOcrAnswer`. Unit-tested.
- **AC-4** The `OCR read` log line includes the read model id and still no plate/VIN text.
- **AC-5** The existing checksum warning copy (NewJob + JobDetail, en/ru/he) becomes neutral: "Couldn't verify this VIN — compare it with the car". Still advisory.
- **AC-6** NewJob: when the VIN was auto-filled by OCR and fails the checksum, a stronger notice ("Read from the photo but couldn't be verified — compare every character with the photo") replaces the neutral one, and the green "auto-filled" tick is hidden. Editing the field returns to normal behaviour.
- **AC-7** NewJob: when the plate was auto-filled and has 7 digits, a notice ("Only 7 digits read — check the plate, a digit may be missing") shows and the green tick is hidden. Never blocks.
- **AC-8** en/ru/he copy for every new or changed string.
- **AC-9** ADR-0009 (status `proposed`) records the read-model change and the `OCR_MODEL` rollback; ADR-0003 marked partially superseded (model line only); `docs/architecture/overview.md` OCR section updated.
- **AC-10** `cd web && npm test && npm run lint && npx tsc -b` and `cd worker && npm test && npm run typecheck` pass.
- **AC-11** Before any deploy: Scout verified to accept a full-resolution image of the size the client can send (up to `MAX_OCR_BYTES` / 2560px), and the 40-job replay through the new code path matches the earlier Scout result (±2).

### Advocate challenge (plan ledger)
| # | Point | Disposition |
|---|---|---|
| P1 | Dashboard-set `OCR_MODEL` is wiped by the next CI `wrangler deploy` (`[vars]` in wrangler.toml, no `keep_vars`) | **Accepted.** Rollback option 1 becomes: uncomment `OCR_MODEL` in `[vars]` and deploy. Added AC-12. |
| P2 | Unknown response shape logs as "unreadable" forever; non-string `response` throws | Accepted: string-only extraction; `console.error` the response keys when no answer field; test |
| P3 | Full-frame cost unmeasured for chat model | Accepted: record neurons/tokens for one full-size read in AC-11 |
| P4 | No client timeout; latency untested | Accepted: measure p50/p95 in replay; add timeout only if p95 > ~5s |
| P5 | 7-digit notice may mostly be false alarms with Scout | Accepted: copy worded as a check, review after a week |
| P6 | `autoFilled` not persisted in draft | Accepted as limitation (degrades to neutral notice, safe) |
| P7 | AC-6/AC-7 untested | Accepted: pure helper + unit tests |
| P8 | AC-5 is copy-only | Accepted |
| P9 | ADR-0009 unnecessary: decisions README says implementation notes are updated in place | Accepted: update ADR-0003's model note instead of a new ADR (AC-9 amended) |
| P10 | Detect model family by prefix `@cf/moondream/` | Accepted |

- **AC-9 (amended)** ADR-0003's model note updated in place (read: Scout, detect: Moondream, `OCR_MODEL` rollback); `overview.md` OCR section updated. No ADR-0009.
- **AC-12** `worker/wrangler.toml` `[vars]` carries a commented `# OCR_MODEL = "@cf/moondream/moondream3.1-9B-A2B"` line with a one-line note that the dashboard is not a durable place for it.
- **AC-13** A read response with no string answer field is logged (keys only, never values) and resolves to the normal unreadable outcome, not a 500.

### Verification (2026-12-04)
- Checks: web 694 tests, lint 0 errors (4 pre-existing warnings), tsc ok; worker 180 tests, typecheck ok.
- AC-11 replay through the new `buildReadInput`/`extractReadAnswer` (same 40 jobs): plates 40/40, VINs 26/40 (2 empty, 12 wrong, checksum flags 7) — matches the earlier Scout run. No "no answer field" errors.
- Latency (crop reads): p50 0.6s, p95 1.0s, max 1.5s → no client timeout needed (P4).
- Cost: crop read ~19 neurons (~760 prompt tokens); 2560px full-frame read ~49 neurons, 1.4s; a 4000×5333 (3.4MB) image is accepted (~5s). Expected per job ≤ today's ~130.
- Review ledger: code-review #3 (photo removal kept the OCR notice) fixed; security #2 (error log length) fixed; docs #5/#6 fixed; code-review #1 (numeric `response`) refuted by replay; #4 (late OCR overwrites typing) pre-existing, out of scope; security #1 (usage alert) → user action before deploy.

## 7. Follow-up: crop size (2026-12-07)

After the switch, production reads cost ~46 neurons against ~19 in the replay (live: ~140–150 neurons per job). Cause: `cropToBox` only ever upscaled, so a crop cut from a 4000px camera original stayed 1500–2000px wide, and Scout bills by image size.

Replay, same 40 jobs, full pipeline (detect → read → whole-photo retry on empty), stored 1920px photos:

| Read input | Plates | VINs | Neurons/job |
|---|---|---|---|
| Crop at production size (old) | 40/40 | 24/40 | ~141 |
| Crop resized to 1024 wide | 40/40 | 25/40 | ~112 |
| **Crop resized to 768 wide (proposed, branch `perf/ocr-crop-768`)** | 40/40 | 25/40 | **~93** |
| No detect, whole photo 1600px | 38/40 | 25/40 | ~101 |
| No detect, whole photo 1024px | 36/40 | 22/40 | ~91 |

Change: `cropToBox` resizes the crop to 768px wide in both directions (`cropOutputSize`), with `imageSmoothingQuality = 'high'`. Skipping detect was rejected (plates worse, not cheaper).

How the rows were made: the "production size" row is a **cost proxy**: the stored-photo crop was upscaled to the width the old code would send from a 3000×4000 original (`max(1024, crop width × 4000/1920)`, median 1808px). Its cost matches live (~141 vs 140–150 neurons/job); its pixels carry no extra detail. The 768/1024 rows resize the stored crop.

### Advocate challenge (2026-12-07)
| # | Point | Disposition |
|---|---|---|
| A1 | The ~141 row can't come from the old code on 1920px photos | **Accepted:** explained above (cost proxy, upscaled). |
| A2 | Replay never shrank a real camera original; aliasing untested; VIN 24/25/25 is within noise | **Accepted as residual risk.** Production's 768 crop is a downscale of a sharper original, so it holds at least the detail of the replay's crop (itself cut from a browser-downscaled 1920 copy). One-pass shrink aliasing is mitigated by `imageSmoothingQuality = 'high'`. Checked after deploy (below). |
| A3 | Width-only sizing leaves height unbounded (tall boxes) | **Rejected with data:** 4 of 80 replay crops were taller than wide (up to 768×8350); Scout billed them 24–49 neurons, no more than a normal crop (it resizes internally). Scaling by the long side would shrink a portrait VIN sticker to ~100px wide. |
| A4 | Whole-photo retry still sends up to 2560px/4MB | **Rejected for now:** whole-frame reads cost ~49 neurons at 1024, 1600 and 2560px alike (internal resize), so capping saves little and may cost the last-rung rescue. |
| A5 | The point is the 10k free line, not money; 1024 is the safe fallback | **Accepted:** 768 is the only measured size keeping a ~92-job day under 10k (~8.6k vs ~10.3k at 1024). |
| A6 | Accuracy drops are silent; need a before/after check | **Accepted:** plan below. |
| A7 | Table said "shipped" before merge | **Fixed.** |

### After deploy
- Deploy Web ran (check the Actions run; LESSONS #7). Old PWA bundles keep the old crop until the service worker updates, so judge from day 2.
- Worker logs, `OCR read` lines: image length for crop reads drops from hundreds of KB to tens of KB (proves phones run the new build); the ok/unreadable ratio per kind stays at the pre-deploy week's level.
- Workers AI analytics: neurons per job ~90–100 (from ~145) over a week.
- Any accuracy complaint or worse ratio: `git revert` the commit and deploy, or raise the width to 1024 (~112/job).
