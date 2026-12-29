import { useState } from 'react';
import type { ReportKind } from './exportReport';
import { serviceName, type ServiceNames } from './serviceName';

/**
 * How the admin's Jobs grid and exports show a job with several services
 * (0033): one row per job with the names joined ("grouped"), or
 * one row per service ("separate"). Remembered per browser, not per user.
 */
export type ServiceRowMode = 'grouped' | 'separate';

export const SERVICE_ROW_MODE_KEY = 'jobsServiceRows';

/** The jobs grid opens grouped. An export report (`report`) keeps its own choice and opens separate. */
export function getServiceRowMode(report?: ReportKind): ServiceRowMode {
  const fallback = report ? 'separate' : 'grouped';
  try {
    const stored = localStorage.getItem(report ? `${SERVICE_ROW_MODE_KEY}:${report}` : SERVICE_ROW_MODE_KEY);
    return stored === 'separate' || stored === 'grouped' ? stored : fallback;
  } catch {
    return fallback; // storage blocked (private mode)
  }
}

export function setServiceRowMode(mode: ServiceRowMode, report?: ReportKind): void {
  try {
    localStorage.setItem(report ? `${SERVICE_ROW_MODE_KEY}:${report}` : SERVICE_ROW_MODE_KEY, mode);
  } catch {
    /* not remembered, still applied for this visit */
  }
}

/** The grid's (or, with `report`, that export report's) toggle, read once and written through on change. */
export function useServiceRowMode(report?: ReportKind): [ServiceRowMode, (mode: ServiceRowMode) => void] {
  const [mode, setMode] = useState<ServiceRowMode>(() => getServiceRowMode(report));
  return [
    mode,
    (next) => {
      setMode(next);
      setServiceRowMode(next, report);
    },
  ];
}

/**
 * A job's services in the reader's language, "Wash, Polish". Names come from
 * the lines themselves, so a retired or deleted service still reads. Empty
 * string for a job with none (callers show their own "no service" text).
 */
export function serviceLabel(lines: ServiceNames[] | null | undefined, language: string): string {
  return (lines ?? []).map((l) => serviceName(l, language)).join(', ');
}

/**
 * The "separate" view of one job: a copy per service line, each carrying only
 * that line in `services`. A job with no lines (logged before 0005) stays one
 * row rather than vanishing. Paging and counts stay per job; this only expands
 * the page already fetched.
 */
export function expandJobRows<J extends { services?: unknown[] | null }>(job: J): J[] {
  const lines = job.services ?? [];
  return lines.length === 0 ? [job] : lines.map((line) => ({ ...job, services: [line] }) as J);
}
