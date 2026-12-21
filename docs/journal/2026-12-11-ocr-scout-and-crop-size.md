# OCR accuracy and cost: Llama 4 Scout reads, neutral VIN notices, 768px crops

- **Shipped:** 2026-12-04 · [#8](https://github.com/VladiKhagay/koch_cars_report/pull/8) `fe47afa` (Scout read, notices) · 2026-12-07 · [#14](https://github.com/VladiKhagay/koch_cars_report/pull/14) `a3c4ffc` (768px crops) · Migration: none
- **Brief:** docs/journal/archive/ocr-read-model-switch.md (evidence, ACs, advocate ledgers, rollback snapshot)

## Goal and AC
Users said OCR was inaccurate, and the checksum warning called correct VINs wrong. Goal: more accurate reads, fewer false alarms, a no-code rollback, then the lowest Workers AI cost.

- AC-1..4 (Scout default read, Moondream detect, request shape per model family, model id in the log, no plate/VIN text). **Verified:** `ocr.test.ts` handler tests, replay through the new code path.
- AC-5..8 (neutral checksum copy, stronger notice for OCR-filled VINs, 7-digit plate notice, en/ru/he). **Verified:** `ocrNotices.test.ts`, `locales.test.ts`. **Not verified** with a real capture in a browser.
- AC-9, 12 (ADR-0003 note updated in place, commented `OCR_MODEL` rollback line in `wrangler.toml`). **Verified:** diff.
- AC-10 checks green, AC-11 Scout takes full-resolution images (a 4000×5333 one was accepted), AC-13 a response with no answer field gives "unreadable", not a 500. **Verified.**
- #14: the crop is always 768px wide. **Verified:** `cropOutputSize` tests; live read cost 46 → 27–32 neurons.
- DoD e2e: **unmet**, the repo has no e2e harness.

## What happened
- **Measured before changing.** A local harness (`ocr-eval/`, git-ignored: real photos) replayed stored photos through detect → crop → read on 40 random jobs.
  - Moondream: plates 37/40, VINs 18/40. Every plate error was a dropped digit, which still passed as a 7-digit plate.
  - Llama 4 Scout: plates 40/40, VINs 26/40.
  - Mistral Small 3.1 was in between. Llama 3.2 Vision was not run: it needs a licence acceptance.
- **The checksum is not universal.** ISO 3779's check digit is only mandatory in North America. Renault/Dacia (`VF1`, `UU1`, `WJ1`) VINs fail it while matching the car. Maker rules were rejected (`vin.ts` forbids inferring meaning from a WMI). Instead, the copy became neutral, and only OCR-filled VINs that fail get the stronger "compare with the photo" notice.
- **A dashboard variable is not a rollback switch.** CI's `wrangler deploy` overwrites dashboard vars with `[vars]`. Rollback is to uncomment `OCR_MODEL` in `wrangler.toml` and deploy (advocate P1).
- **I got the cost estimate wrong first.** It came from per-call averages. The user pointed out the free tier ran out every day. Recomputing from jobs/day and the usage graph gave ~130 neurons per job.
- **Cost per job went up after the switch** (~148 neurons, against ~19 per read in the replay). Cause: `cropToBox` only ever upscaled, so crops from camera originals stayed 1500–2000px wide, and Scout bills by image size. A size replay showed 768px reads as well (plates 40/40, VIN 25/40) at ~93 per job. Skipping detect was rejected: plates got worse and it wasn't cheaper.
- **Live after a week:** ~98–115 neurons per job (from ~148), 1.07–1.26 reads per photo (unchanged, so no more empty reads), 0 Worker errors. Normal days stayed under the 10k free allowance. My test runs were the only days over it.
- **Free plan ruled out.** Worker CPU p99 is ~40–130ms, against the free plan's 10ms. $5 is the floor.
- **Analytics access:** an account-owned read-only token (Account Analytics: Read) reads neurons per model and Worker requests via GraphQL. It does not read Workers Logs (403), so the `ok`/`unreadable` ratio is checked in the dashboard.

## Review findings
- #8 code review: photo removal kept the OCR notice. **Fixed:** `autoFilled` is cleared.
- #8 security: error log length was unbounded. **Fixed:** capped at 300 characters.
- #8 code review: a numeric `response` field. **Refuted** by the replay: always a string.
- #8: a late OCR result can overwrite typing. **Pre-existing**, left out of scope.
- #14 code review: default `'low'` smoothing when shrinking. **Fixed:** set to `'high'`.
- #14 advocate: 768 never tested on real camera originals. **Accepted as residual risk** and watched after deploy.
- #14 advocate: tall crops have unbounded height. **Rejected with data:** billed 24–49 neurons.
- #14 advocate: the whole-photo retry costs as much as at 2560px. **Rejected:** whole-frame reads cost ~49 at any size.

## Lessons
| Lesson | Promoted to | Where |
|---|---|---|
| `wrangler.toml` `[vars]` overwrite dashboard vars on every CI deploy; a config switch (rollback, model) must live in `[vars]` | rule | `.claude/rules/worker.md` |
| OCR model, prompt or image-size changes are replayed on stored photos before deploy, and neurons per job are checked in analytics after | rule | `.claude/rules/worker.md` |
| Workers AI vision models bill by image size: send the smallest image that still reads | check | `web/src/lib/image.test.ts` (`cropOutputSize`) |
| A failed VIN check digit is advisory, never "wrong VIN"; no maker/WMI rules | rule + check | `.claude/rules/web-ui.md`; `web/src/lib/ocrNotices.test.ts` |
| Estimate AI cost from jobs/day and the daily free allowance, not per-call averages | rule | [operations](../architecture/operations.md) §8 |
