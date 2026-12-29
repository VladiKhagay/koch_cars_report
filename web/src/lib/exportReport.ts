import type { Range } from './dateRange';
import type { ExportLang } from './reportConfig';

/** The two files the export screen makes. Each keeps its own settings. */
export type ReportKind = 'customer' | 'payments';

/** The file languages, each in its own name. */
export const EXPORT_LANG_NAME: Record<ExportLang, string> = { he: 'עברית', en: 'English' };

/** The report `?report=` names. Worker pay is admin only, so anyone else always gets the customer report. */
export function reportFromParam(param: string | null, isAdmin: boolean): ReportKind {
  return isAdmin && param === 'payments' ? 'payments' : 'customer';
}

/** Why a period can't be exported, or null when it can. A cleared date input is ''. */
export function periodProblem({ from, to }: Range): 'incomplete' | 'reversed' | null {
  if (!from || !to) return 'incomplete';
  return from > to ? 'reversed' : null;
}

/** Both ends are inclusive local calendar days, as in the jobs grid. Only for a period with no problem. */
export function periodBounds({ from, to }: Range): { fromIso: string; toIso: string } {
  return {
    fromIso: new Date(`${from}T00:00:00`).toISOString(),
    toIso: new Date(`${to}T23:59:59.999`).toISOString(),
  };
}
