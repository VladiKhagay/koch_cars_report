---
paths:
  - "web/src/**"
  - "car-prep-tracker/web/src/**"
---

# Web UI rules

Loaded when touching `web/src/`. Background: [ADR-0006](../../docs/decisions/0006-design-language.md), [ADR-0007](../../docs/decisions/0007-offline-queue-deferred-video.md), `DESIGN.md`, `PRODUCT.md`, [design brief](../../docs/design/DESIGN-BRIEF.md).

- **Tailwind v4: no config file.** Tokens live in the `@theme` block of `web/src/index.css`. An unknown utility compiles to nothing, silently: check the token exists.
- Use the `web/src/components/ui.tsx` vocabulary (`Page`, `Card`, `Button`, `Field`, `Select`, `ConfirmAction`, …). Don't restyle per screen.
- Icons only through `components/Icon.tsx`. Pages never import `lucide-react` directly.
- Every interactive element clears a 44px tap target. `Badge` is never an action. Destructive actions go through `ConfirmAction`.
- Contrast is computed: `ink-500` is the lightest text token; `ink-400` is never text. Brand grey is not a UI border.
- Every string goes through i18n in **all three** of `locales/en.json`, `ru.json` and `he.json` (`locales.test.ts` checks parity); Russian uses `_one/_few/_many/_other` plurals, Hebrew `_one/_two/_other`. Leave room for longer Russian copy.
- OCR is an accelerator: every failure path resolves to manual entry, never a blocked form.
- A failed VIN check digit is advisory ("couldn't verify"), never "wrong VIN": many European makers don't use it. No maker/WMI rules.
- Offline queue: job entries go first; a video failure never blocks a job.
- `xlsx` is pinned to the SheetJS CDN tarball 0.20.3. Don't move it back to the npm registry.
- `lookupCache.cached()`: one key, one exported loader. Two screens caching different query shapes under the same key get whichever loaded first.
- Debounced saves, queues and other stateful logic go in a plain `lib/` module with unit tests (as `mealSaveQueue.ts`), not inside a page: there is no DOM test environment, so logic left in a component is untested.
- Customer-report columns: the saved layout is a default, not a gate (any exporter can tick any offered column for one download). Restrict a column in `availableColumns()`. A new key needs a migration first (0048), or every layout save fails.
- A filter's option list includes everyone who can own a row in that scope: admins log jobs at any site, so a site's worker list is its people plus every admin (`fetchFilterWorkers`).
- Adding text to a table cell squeezes the other columns. Compare row heights before and after in a browser, with real data, at phone and desktop widths.
- Missing UI guards are cosmetic; real permission checks are RLS (don't add client-only "security").
