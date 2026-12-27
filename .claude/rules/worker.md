---
paths:
  - "worker/**"
  - "car-prep-tracker/worker/**"
---

# Worker (Cloudflare Worker, Hono) rules

Loaded when touching `worker/`. Background: [ADR-0001](../../docs/decisions/0001-database-is-the-authorization-layer.md), [ADR-0004](../../docs/decisions/0004-asymmetric-jwt.md), [ADR-0005](../../docs/decisions/0005-invite-only-registration.md), [SECURITY-NOTES](../../docs/security/SECURITY-NOTES.md).

- **Auth flows are invite-only by default.** Reset password, magic link, invite, sign-up: limit to invited, active users, checked server-side in the Worker, not only in the UI.
- **Never trigger Supabase auth emails for arbitrary addresses.** Verify the user exists and is active before calling any auth email API.
- Every endpoint verifies the caller's Supabase JWT (JWKS, ES256), except `/health` and `/forgot-password`, the only two public routes. No `SUPABASE_JWT_SECRET`.
- Storage endpoints forward the **caller's own JWT** to Supabase so R2 access inherits RLS (`can_write_photo`, `can_view_photo`). Don't re-implement permission checks in the Worker.
- The service-role key is used in exactly three files. Don't add another use without a security review:
  - `src/invite.ts`: only after verifying the caller is an active admin.
  - `src/userActive.ts`: only after `set_user_active` succeeds under the caller's own JWT.
  - `src/forgotPassword.ts`: public, so it is rate-limited (`RESET_LIMITER`), emails only invited, active users, and always gives the same answer whether or not the account exists.
- Content types are sniffed/pinned server-side, never echoed from the client.
- New routes get a rate limiter (see `UPLOAD_LIMITER`, `VIDEO_START_LIMITER`).
- `ALLOWED_ORIGINS` is pinned to the app origin, never `*`.
- Keep parsing logic pure and unit-tested (pattern: `parseOcrAnswer`).
- **Config switches live in `wrangler.toml` `[vars]`.** CI's `wrangler deploy` overwrites variables set only in the dashboard (no `keep_vars`), so a rollback or model switch set there is wiped by the next deploy.
- **OCR model, prompt or image-size changes:** replay them on stored photos before deploy (journal `archive/ocr-read-model-switch.md` §2, §7), and check neurons per job in Workers AI analytics after. Vision models bill by image size.
- A change here also gets `security-reviewer` in `/engineer`.
