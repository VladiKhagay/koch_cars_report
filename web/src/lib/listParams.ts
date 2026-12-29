import { useCallback, type MouseEvent } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { UUID } from './uuid';

/**
 * The list screens (/jobs, /mine) keep their filters, page and sort in the URL,
 * so opening a job and coming back (Back, or the in-app back link) lands on the
 * same view. Garbage in the URL reads as the default, never as an error.
 */


/** `page` is 1-based in the URL and absent on page 1; returned 0-based. */
export function readPage(params: URLSearchParams): number {
  const raw = params.get('page') ?? '';
  // Capped: a 20-digit page would overflow the range offset into a parse error.
  return /^\d{1,6}$/.test(raw) && Number(raw) >= 1 ? Number(raw) - 1 : 0;
}

/** A column sort, as a `sort` param: the key, `-` prefixed for descending. */
export interface SortParam<K extends string> {
  key: K;
  asc: boolean;
}

/** `sort` read against an allowlist of keys; anything else is `fallback`. */
export function readSort<K extends string>(raw: string | null, keys: readonly K[], fallback: SortParam<K>): SortParam<K> {
  const v = raw ?? '';
  const key = keys.find((k) => k === v.replace(/^-/, ''));
  return key ? { key, asc: !v.startsWith('-') } : fallback;
}

/** The param for a sort, or null for the default (never written). */
export function writeSort<K extends string>(sort: SortParam<K>, fallback: SortParam<K>): string | null {
  return sort.key === fallback.key && sort.asc === fallback.asc ? null : `${sort.asc ? '' : '-'}${sort.key}`;
}

/**
 * A real calendar `YYYY-MM-DD` date, or '' for anything else. 2026-02-30 is
 * not a date: the filters feed it to `toISOString()`, which throws.
 */
export function readDate(v: string | null): string {
  if (!v || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return '';
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v ? v : '';
}

/** A comma-separated id list, keeping only real UUIDs. */
export function readIds(v: string | null): string[] {
  return (v ?? '').split(',').filter((id) => UUID.test(id));
}

/** Prefix of a `worker` param that holds a typed name (jobs.worker_label, 0040) instead of a user id. */
export const LABEL_PREFIX = 'label:';

/**
 * The `worker` filter: a user id, or `label:<name>` for a person with no account.
 * One param, so picking either replaces the other. Never trimmed or cleaned: the
 * name must match the stored one exactly. One the database would refuse (over 60 characters, or invisible ones) is no filter.
 */
export function readWorker(v: string | null): { workerId: string; workerLabel: string } {
  if (!v?.startsWith(LABEL_PREFIX)) return { workerId: readIds(v)[0] ?? '', workerLabel: '' };
  const label = v.slice(LABEL_PREFIX.length);
  return { workerId: '', workerLabel: [...label].length <= 60 && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(label) ? label : '' };
}

export type ParamPatch = Record<string, string | null | undefined>;
export interface PatchOptions {
  /** Keep the current page. Otherwise any change sends the list back to page 1. */
  keepPage?: boolean;
}

/**
 * The next query string: each key set, or removed when empty (defaults are never
 * written). `page` goes unless the patch sets it or `keepPage`: a new filter or
 * sort invalidates the page number, in the same URL change, so one change is one load.
 */
export function patchParams(prev: URLSearchParams, patch: ParamPatch, opts: PatchOptions = {}): URLSearchParams {
  const next = new URLSearchParams(prev);
  if (!opts.keepPage && !('page' in patch)) next.delete('page');
  for (const [key, value] of Object.entries(patch)) {
    if (value) next.set(key, value);
    else next.delete(key);
  }
  return next;
}

/**
 * The URL's search params and a patcher. Replace rather than push: a debounced
 * search would otherwise stack one history entry per pause, and Back would walk
 * them one by one.
 *
 * The updater sees this render's params, not the latest URL: call it once per
 * event with the whole patch.
 */
export function useListParams() {
  const [params, setParams] = useSearchParams();
  const update = useCallback(
    (patch: ParamPatch, opts?: PatchOptions) => setParams((prev) => patchParams(prev, patch, opts), { replace: true }),
    [setParams],
  );
  return [params, update] as const;
}

/* ------------------------------------------------------------------ back */

/** Link state a list sets on its job links, so the job page knows Back returns to it. */
export const FROM_LIST = { fromList: true } as const;

/**
 * Where a job page's back control goes: one step back in history (-1) when the
 * reader came from a list, which brings back its filters, page and scroll;
 * otherwise the fixed fallback (a bare history step could land on the new-job form).
 */
export function backTarget(state: unknown, fallback: string): string | -1 {
  return (state as { fromList?: unknown } | null)?.fromList === true ? -1 : fallback;
}

/** `onLinkClick` for a `<Link to={fallback}>` (new tab / middle click still work); `go` for buttons. */
export function useBack(fallback: string) {
  const location = useLocation();
  const navigate = useNavigate();
  const target = backTarget(location.state, fallback);
  return {
    onLinkClick: (e: MouseEvent) => {
      if (target !== -1 || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      navigate(-1);
    },
    /** Replaces when falling back: the job being left may be gone (deleted, not found). */
    go: (to: string = fallback) => (target === -1 ? navigate(-1) : navigate(to, { replace: true })),
  };
}
