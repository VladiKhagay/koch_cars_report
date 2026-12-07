/**
 * Meal vouchers (0044): per-site roster names and their count per month.
 * Pure helpers for the Meals screen and its Excel export; the database is the
 * control (RLS, CHECKs, the future-month guard), these only keep the screen
 * from offering what it would refuse.
 */
import type { Cell } from './exports';
import { SHEET_HEADERS_BY_LANG, type ExportLang } from './reportConfig';

// Names follow jobs.worker_label's rules (0044 copies 0040's CHECK): one cleaner.
export { cleanWorkerLabel as cleanMealName, MAX_WORKER_LABEL as MAX_MEAL_NAME } from '../pages/workerJobs';

export interface MealRosterRow {
  id: string;
  name: string;
  deleted_at: string | null;
}

export interface MealCountRow {
  roster_id: string;
  count: number;
}

export interface MealRow {
  id: string;
  name: string;
  count: number;
  deleted: boolean;
}

/** meal_counts.count's CHECK (0044). */
export const MAX_MEAL_COUNT = 999;

/**
 * One month's grid: every live name (no row = 0), plus a deleted name only
 * where it has a count above 0 that month (its history stays readable).
 */
export function mealRows(roster: MealRosterRow[], counts: MealCountRow[]): MealRow[] {
  const byId = new Map(counts.map((c) => [c.roster_id, c.count]));
  return roster
    .map((r) => ({ id: r.id, name: r.name, count: byId.get(r.id) ?? 0, deleted: r.deleted_at !== null }))
    .filter((r) => !r.deleted || r.count > 0)
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** A typed or stepped count the database takes: an integer 0..999. */
export function clampCount(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.min(MAX_MEAL_COUNT, Math.max(0, Math.trunc(n)));
}

/** `yyyy-mm` (or any `yyyy-mm-dd`) to the `yyyy-mm-01` meal_counts.month stores. */
export function monthStart(month: string): string {
  return `${month.slice(0, 7)}-01`;
}

/**
 * The current month in Israel time, `yyyy-mm`: the boundary the database's
 * future-month guard uses (0044), whatever the device's own time zone.
 */
export function israelMonth(now = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit' })
    .formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}`;
}

/**
 * Text in the file, fixed per export language like the other exports (never
 * the UI language: a Russian-UI admin's Hebrew file is all Hebrew). `allSites`
 * stands in for the site name in the all-sites title.
 */
export const MEAL_LABELS: Record<ExportLang, { title: string; site: string; name: string; count: string; total: string; sheet: string; allSites: string }> = {
  en: { title: 'Meal vouchers', site: SHEET_HEADERS_BY_LANG.en.site, name: SHEET_HEADERS_BY_LANG.en.worker, count: 'Vouchers', total: 'Total', sheet: 'Meals', allSites: 'All sites' },
  he: { title: 'שוברי ארוחה', site: SHEET_HEADERS_BY_LANG.he.site, name: SHEET_HEADERS_BY_LANG.he.worker, count: 'שוברים', total: 'סה"כ', sheet: 'ארוחות', allSites: 'כל האתרים' },
};

/** The sheet's title row: `Meal vouchers — {site} — {yyyy-mm}`, site null = all sites, in the file's language. */
export function mealSheetTitle(siteName: string | null, month: string, lang: ExportLang): string {
  const l = MEAL_LABELS[lang];
  return `${l.title} — ${siteName ?? l.allSites} — ${month.slice(0, 7)}`;
}

export interface MealExportRow {
  site?: string;
  name: string;
  count: number;
}

/**
 * One row per person per site: names equal after trim, ignoring case (a
 * deleted name and its re-added twin, AC-13), sum their counts. The first
 * spelling and position win.
 */
export function mergeMealRows(rows: MealExportRow[]): MealExportRow[] {
  const merged = new Map<string, MealExportRow>();
  for (const r of rows) {
    const key = `${r.site ?? ''}\u0000${r.name.trim().toLowerCase()}`;
    const hit = merged.get(key);
    if (hit) hit.count += r.count;
    else merged.set(key, { ...r });
  }
  return [...merged.values()];
}

/**
 * The accounting sheet: a title row (site and month, built by the caller), the
 * header, one row per name with a count above 0 (zeros stay on screen only;
 * same-name rows merged, mergeMealRows), and a total. Counts stay numbers so
 * the file sums. `withSite` adds the Site column for the admin's all-sites file.
 */
export function buildMealSheet(rows: MealExportRow[], title: string, lang: ExportLang, withSite: boolean): Cell[][] {
  const l = MEAL_LABELS[lang];
  const shown = mergeMealRows(rows).filter((r) => r.count > 0);
  const total = shown.reduce((sum, r) => sum + r.count, 0);
  return [
    [title],
    withSite ? [l.site, l.name, l.count] : [l.name, l.count],
    ...shown.map((r) => (withSite ? [r.site ?? '', r.name, r.count] : [r.name, r.count])),
    withSite ? [l.total, '', total] : [l.total, total],
  ];
}

/**
 * `meals-{site}-{yyyy-mm}.xlsx`, or `meals-all-sites-{yyyy-mm}.xlsx`. The site
 * name goes in as typed, as the stats and payments exports do (the browser
 * cleans the download name).
 */
export function mealFileName(siteName: string | null, month: string): string {
  return `meals-${siteName ?? 'all-sites'}-${month.slice(0, 7)}.xlsx`;
}

/**
 * The `meals.*` message for a refused write. Counts: 22023 is the future-month
 * guard, anything else names the person (`{{name}}`). Names: 23505 is the
 * live-name unique index, 23514 the name CHECK. Anything else (network, RLS)
 * is a plain "couldn't save".
 */
export function mealErrorKey(code: string | undefined, kind: 'count' | 'name'): string {
  if (code === '22023' && kind === 'count') return 'meals.futureMonth';
  if (kind === 'count') return 'meals.countSaveFailed';
  if (code === '23505' && kind === 'name') return 'meals.duplicateName';
  if (code === '23514' && kind === 'name') return 'meals.invalidName';
  return 'meals.saveFailed';
}
