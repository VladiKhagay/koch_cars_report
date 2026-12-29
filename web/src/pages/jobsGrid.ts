import type { CarassoJob } from '../lib/types';
import type { ServiceNames } from '../lib/serviceName';
import { expandJobRows, type ServiceRowMode } from '../lib/serviceRows';

/**
 * What the grid shows of a job, whichever view it came from. Managers and
 * admins read `jobs_manager` (crew is resolved from ids); Carasso reads
 * `jobs_carasso` (crew arrives as a string, or null while names are hidden).
 * No money: the list never shows pay or client prices.
 */
export interface JobRow {
  id: string;
  site_id: string;
  created_at: string;
  plate: string | null;
  vin: string | null;
  brand: string | null;
  billing_code: string | null;
  duplicate_of_job_id: string | null;
  /** Set on a soft-deleted job, which only an admin's "Deleted jobs" view lists. */
  deleted_at: string | null;
  coworker_ids: string[];
  worker: { id: string; name: string } | null;
  /** A typed name standing in for the worker (0040); managers/admins only. */
  worker_label: string | null;
  /** Carasso only: everyone on the job, already joined. */
  crew: string | null;
  /** The job's services, names only (the views' lines also carry pay or client prices). */
  services: ServiceNames[];
}

/** A view's service lines cut down to their names, so no money ever reaches a grid row. */
export function gridServices(lines: ServiceNames[] | null | undefined): ServiceNames[] {
  return (lines ?? []).map(({ name_en, name_ru, name_he }) => ({ name_en, name_ru, name_he }));
}

/** A `jobs_manager` row in the grid's shape: names-only services, crew resolved later from ids. */
export function managerRow(
  r: Omit<JobRow, 'crew' | 'services' | 'worker_label'> & { services?: ServiceNames[] | null; worker_label?: string | null },
): JobRow {
  return {
    id: r.id,
    site_id: r.site_id,
    created_at: r.created_at,
    plate: r.plate,
    vin: r.vin,
    brand: r.brand,
    billing_code: r.billing_code,
    duplicate_of_job_id: r.duplicate_of_job_id,
    deleted_at: r.deleted_at,
    coworker_ids: r.coworker_ids ?? [],
    worker: r.worker,
    worker_label: r.worker_label ?? null,
    crew: null,
    services: gridServices(r.services),
  };
}

/**
 * The rows the grid draws from one fetched page: as-is (grouped), or one per
 * service (separate). Paging and the count stay per job; only this page expands.
 */
export function gridRows(rows: JobRow[], mode: ServiceRowMode): JobRow[] {
  return mode === 'separate' ? rows.flatMap((r) => expandJobRows(r)) : rows;
}

/** A `jobs_carasso` row in the grid's shape. Pure, so it is testable. */
export function carassoRow(r: CarassoJob): JobRow {
  return {
    id: r.id,
    site_id: r.site_id,
    created_at: r.created_at,
    plate: r.plate,
    vin: r.vin,
    brand: r.brand,
    billing_code: r.billing_code,
    duplicate_of_job_id: null,
    deleted_at: null, // the view drops deleted jobs
    coworker_ids: [],
    worker: null,
    // jobs_carasso folds a typed name into `crew` (and hides it with the rest).
    worker_label: null,
    crew: r.crew,
    // A row without `services` (older view) falls back to the joined names, as one entry.
    services: r.services
      ? gridServices(r.services)
      : r.service_name_en
        ? [{ name_en: r.service_name_en, name_ru: r.service_name_ru, name_he: r.service_name_he }]
        : [],
  };
}

/**
 * Who worked on a job, for the grid. On a typed name (0040) `loggedBy` adds the
 * account that submitted it, so filtering by that admin explains its own rows.
 */
export function gridCrew(
  job: Pick<JobRow, 'crew' | 'worker' | 'worker_label'>,
  coworkers: string[],
): { names: string; loggedBy: string | null } {
  if (job.crew !== null) return { names: job.crew, loggedBy: null };
  const names = [job.worker_label || job.worker?.name || '—', ...coworkers].join(', ');
  return { names, loggedBy: (job.worker_label && job.worker?.name) || null };
}

/** Which columns the grid offers: pure, so the role rules are testable. */
export function gridColumnPlan(opts: { isCarasso: boolean; showSite: boolean; hideNames: boolean }) {
  return {
    site: opts.showSite,
    worker: !(opts.isCarasso && opts.hideNames),
    // Carasso reads the reservation number; it never edits it or sees duplicate flags.
    editBilling: !opts.isCarasso,
    flags: !opts.isCarasso,
  };
}


/**
 * Which side of soft delete the grid asks for. Only an admin gets the deleted
 * list, whatever the URL says. Carasso gets neither filter: its view has no
 * `deleted_at` (naming it fails the query) and drops deleted jobs itself.
 */
export function deletedScope(role: string | undefined, param: string | null) {
  const onlyDeleted = role === 'admin' && param === '1';
  return { onlyDeleted, excludeDeleted: role !== 'carasso' && !onlyDeleted };
}
