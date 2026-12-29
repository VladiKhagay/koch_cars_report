import { supabase } from './supabase';
import {
  uploadPhoto,
  HttpError,
  startVideoUpload,
  uploadVideoPart,
  completeVideoUpload,
  PIECE_TIMEOUT_MS,
} from './workerApi';
import { VIDEO_PART_BYTES } from './video';
import { searchTerm } from './search';
import { UUID } from './uuid';
import { vinChecksumValid } from './vin';
import type { Job, JobServiceLine, PhotoKind, PreviousJob, Service } from './types';

/** The optional slots, in the order they are filled. Matches migration 0039. */
export const EXTRA_KINDS: PhotoKind[] = ['extra_1', 'extra_2', 'extra_3', 'extra_4', 'extra_5'];
export const MAX_EXTRA_PHOTOS = EXTRA_KINDS.length;

/** A payload submitJob refuses before calling anything: resending it can never succeed. */
export class InvalidJobError extends Error {}

/**
 * Why the database refused a new job, when the site explains it (0041/0042).
 * Used as the InvalidJobError message, so the queue's `lastError` holds the
 * code and the card can say it in the worker's language (QueuedJobs).
 */
export const SITE_REFUSALS = ['site-disabled', 'site-needs-vin', 'site-needs-plate'] as const;
export type SiteRefusal = (typeof SITE_REFUSALS)[number];

/**
 * After a 42501 on create_job: reads the site once and names the rule the job
 * breaks, or null (lookup failed, or the site allows it: some other refusal).
 */
async function siteRefusal(siteId: string, plate: string | null, vin: string | null): Promise<SiteRefusal | null> {
  try {
    const { data, error } = await supabase
      .from('sites')
      .select('active, vin_rule, plate_rule')
      .eq('id', siteId)
      .maybeSingle();
    if (error || !data) return null;
    if (!data.active) return 'site-disabled';
    if (data.vin_rule === 'required' && !vin) return 'site-needs-vin';
    if (data.plate_rule === 'required' && !plate) return 'site-needs-plate';
    return null;
  } catch {
    return null;
  }
}

/**
 * True when retrying `submitJob` with the same payload can never succeed: a
 * 4xx from the Worker, a payload submitJob itself refuses (InvalidJobError),
 * a Postgres RLS rejection (42501), check violation (23514, e.g. create_job
 * given no service, or a job with neither plate nor VIN, 0042), not-null
 * violation (23502) or foreign-key violation (23503, e.g. its site was deleted, 0041). Anything else is treated as transient so an outage never
 * drops data. 401 (token mid-refresh), 408 and 429 (rate limit hit while
 * flushing a backlog) clear on their own.
 */
const RETRYABLE_4XX = [401, 408, 429];
const PERMANENT_PG_CODES = ['42501', '23514', '23502', '23503']; // insufficient_privilege, check_violation, not_null_violation, foreign_key_violation

export function isPermanentError(err: unknown): boolean {
  if (err instanceof InvalidJobError) return true;
  if (err instanceof HttpError) {
    return err.status >= 400 && err.status < 500 && !RETRYABLE_4XX.includes(err.status);
  }
  const code = (err as { code?: string } | null | undefined)?.code;
  return code !== undefined && PERMANENT_PG_CODES.includes(code);
}

/** The Worker asking us to slow down: not retried within a run, and not a failed attempt. */
export function isRateLimited(err: unknown): boolean {
  return err instanceof HttpError && err.status === 429;
}

export interface NewJobPayload {
  siteId: string;
  workerId: string;
  /** Optional: `null` (or empty) when the car has no physical plate. */
  plate: string | null;
  /** `null` (or empty) when there is none. The site decides whether a new job needs it (0042); a job needs a plate or a VIN. */
  vin: string | null;
  brand: string | null;
  workerNote: string | null;
  /** Every service done on the car, at least one (0033). Duplicates are dropped. */
  serviceIds: string[];
  /**
   * Legacy: payloads queued before 0033 carry one service here and no
   * `serviceIds`. Read once in submitJob; delete once every device has flushed its queue.
   */
  serviceId?: string;
  /** Up to two co-workers. Absent on payloads queued before migration 0019. */
  coworkerIds?: string[];
  /** `null` when no plate photo was taken (e.g. the car has no plate). */
  plateBlob: Blob | null;
  /** `null` when no VIN photo was taken; the VIN is often unreadable, so it can't be required. */
  vinBlob: Blob | null;
  /** Up to three optional photos — damage, interior, anything worth a record. */
  extraBlobs?: Blob[];
  /** Optional condition video (≤2.5 min, recorded in-app). Missing on payloads queued before it existed. */
  videoBlob?: Blob | null;
  /** Set once the row exists, so a retry after a failed upload resumes instead of inserting a second job. */
  jobId?: string;
  /**
   * A name typed by a manager/admin for someone with no account (0040). Only
   * with `workerId` = the submitter; the database refuses it otherwise.
   */
  workerLabel?: string | null;
  /**
   * Who pressed Submit on this phone: the queue's owner. Differs from
   * `workerId` when a manager/admin logged the car for a worker. Absent on
   * payloads queued before 0040, where the submitter was always `workerId`.
   */
  submittedBy?: string;
}

/**
 * Creates a job row with its services, then uploads its photos (the Worker's /upload checks the
 * job exists). `jobId` is recorded on the payload before any upload starts so
 * a retry never inserts a second job for the same car.
 */
export async function submitJob(payload: NewJobPayload): Promise<string> {
  /* An absent plate is NULL, never '': an empty string would collide in the duplicate check. */
  const plate = payload.plate?.toUpperCase().trim() || null;
  const vin = payload.vin?.toUpperCase().trim() || null;

  let jobId = payload.jobId;

  if (!jobId) {
    const serviceIds = jobServiceIds(payload);
    // Checked only before the row exists: a queued retry with a jobId just finishes its photos.
    if (serviceIds.length === 0) throw new InvalidJobError('Job requires at least one service');
    // Same for "a plate or a VIN" (0042): guarded here for retry-queue payloads and direct callers.
    if (!plate && !vin) throw new InvalidJobError('Job requires a plate or a VIN');
    // One call so the job and its services land together or not at all (create_job, 0033).
    // No prices are sent: the database snapshots them from the catalog. Nor is
    // duplicate_of_job_id: the database flags a repeat VIN or plate on insert (0029),
    // which also covers jobs queued offline.
    const { data, error } = await supabase.rpc('create_job', {
      p_site_id: payload.siteId,
      p_worker_id: payload.workerId,
      p_plate: plate,
      p_vin: vin,
      p_vin_valid_checksum: vin ? vinChecksumValid(vin) : null,
      p_brand: payload.brand,
      p_worker_note: payload.workerNote,
      // Same call as the job itself, so a retry can never land the car
      // without its crew (or the crew twice).
      p_coworker_ids: payload.coworkerIds ?? [],
      p_service_ids: serviceIds,
      p_worker_label: payload.workerLabel ?? null,
    });

    if (error?.code === '42501') {
      // Refused by jobs_insert: if the site explains it (disabled, or a rule
      // changed since the form was filled in, e.g. offline), say which.
      // Still permanent either way.
      const reason = await siteRefusal(payload.siteId, plate, vin);
      if (reason) throw new InvalidJobError(reason);
    }
    if (error || !data) throw error ?? new Error('Job creation failed');

    jobId = data as string;
    // Mutating the caller's object on purpose: it is the same object handed to
    // enqueueForRetry, and IndexedDB stores it as-is.
    payload.jobId = jobId;
  }

  const extras = (payload.extraBlobs ?? []).slice(0, MAX_EXTRA_PHOTOS);
  const uploads: { kind: PhotoKind; blob: Blob }[] = [
    // A job with no plate/VIN photo simply has no row of that kind, rather
    // than an empty object standing in for one.
    ...(payload.plateBlob ? [{ kind: 'plate' as PhotoKind, blob: payload.plateBlob }] : []),
    ...(payload.vinBlob ? [{ kind: 'vin' as PhotoKind, blob: payload.vinBlob }] : []),
    ...extras.map((blob, i) => ({ kind: EXTRA_KINDS[i], blob })),
    // The video is never sent here: it follows as its own queue entry (submitVideo),
    // so Submit does not wait on a 75MB upload. videoBlob stays on the payload
    // only so a queued entry can hand it over (see flushQueue).
  ];

  /* ponytail: a retry re-sends every upload, even ones that landed. Skip kinds already in R2 if mobile data becomes a concern. */

  const keys = await Promise.all(uploads.map((u) => uploadPhoto(jobId, u.kind, u.blob)));

  // A car with no photos at all (plate and VIN photos are optional) has nothing to record.
  if (uploads.length === 0) return jobId;

  // Unique on (job_id, kind) since 0022: a retry that already wrote these rows is a no-op.
  const { error: photoError } = await supabase
    .from('photos')
    .upsert(
      uploads.map((u, i) => ({ job_id: jobId, kind: u.kind, r2_key: keys[i] })),
      { onConflict: 'job_id,kind', ignoreDuplicates: true },
    );
  if (photoError) throw photoError;

  return jobId;
}

/** A payload's services, deduplicated, reading pre-0033 queued payloads' single `serviceId` too. */
function jobServiceIds(payload: Pick<NewJobPayload, 'serviceIds' | 'serviceId'>): string[] {
  const ids = payload.serviceIds?.length ? payload.serviceIds : payload.serviceId ? [payload.serviceId] : [];
  return [...new Set(ids)];
}

/**
 * Replaces a job's services (0033). The database keeps the price snapshot of
 * services already on the job and stamps the current price on new ones, and
 * refuses the call once the worker's edit window has closed (42501). An empty
 * list is refused here: a job always has at least one service.
 */
export async function setJobServices(jobId: string, serviceIds: string[]): Promise<{ error: { message: string; code?: string } | null }> {
  const ids = [...new Set(serviceIds)];
  if (ids.length === 0) return { error: { message: 'at least one service' } };
  const { error } = await supabase.rpc('set_job_services', { p_job_id: jobId, p_service_ids: ids });
  return { error };
}

/**
 * What the picked services pay at today's catalog price: the live total on
 * the form. The database snapshots its own figure on submit; this is only shown.
 * Summed in whole cents so 0.1 + 0.2 shows as 0.3.
 */
export function serviceTotal(catalog: Pick<Service, 'id' | 'worker_price'>[], serviceIds: string[]): number {
  const price = new Map(catalog.map((s) => [s.id, s.worker_price]));
  let cents = 0;
  for (const id of new Set(serviceIds)) cents += Math.round((price.get(id) ?? 0) * 100);
  return cents / 100;
}

/** Where a resumable video upload got to: the R2 upload and every piece that landed, in order. */
export type VideoUpload = { uploadId: string; partSize: number; parts: { partNumber: number; etag: string }[] };

/**
 * Saved state is only trusted if it was made with today's piece size and has
 * pieces exactly 1..k, at most as many as a clip of `size` bytes has.
 */
export function resumable(u: VideoUpload | null | undefined, size: number): u is VideoUpload {
  const totalParts = Math.max(1, Math.ceil(size / VIDEO_PART_BYTES));
  return (
    !!u &&
    typeof u.uploadId === 'string' &&
    u.partSize === VIDEO_PART_BYTES &&
    Array.isArray(u.parts) &&
    u.parts.length >= 1 &&
    u.parts.length <= totalParts &&
    u.parts.every((p, i) => p?.partNumber === i + 1 && typeof p.etag === 'string')
  );
}

/** Backoff before the 2nd and 3rd try of one request within a run. */
const RETRY_DELAYS_MS = [2_000, 6_000];

/** A transient failure (dropped signal) is retried here before the whole run gives up. */
async function withRetries<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      const gone = err instanceof HttpError && err.status === 410;
      // A 429 is not retried here: these backoffs fall inside the same 60 s limiter window.
      if (signal?.aborted || gone || isRateLimited(err) || isPermanentError(err) || attempt >= RETRY_DELAYS_MS.length) throw err;
      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAYS_MS[attempt]));
    }
  }
}

/**
 * Sends the video in VIDEO_PART_BYTES pieces, continuing `upload` when given.
 * Returns the stored key. Only one piece is read into memory at a time.
 */
async function sendVideoPieces(
  jobId: string,
  blob: Blob,
  upload: VideoUpload | null,
  save: (u: VideoUpload | null) => void | Promise<void>,
  signal?: AbortSignal,
): Promise<string> {
  const P = VIDEO_PART_BYTES;
  const totalParts = Math.max(1, Math.ceil(blob.size / P));
  let state = upload;
  if (!state) {
    const started = await withRetries(() => startVideoUpload(jobId, blob.slice(0, P), signal), signal);
    state = { uploadId: started.uploadId, partSize: P, parts: [{ partNumber: 1, etag: started.etag }] };
    await save(state);
  }
  for (let n = state.parts.length + 1; n <= totalParts; n++) {
    const { uploadId }: VideoUpload = state;
    // A lost response leaves n unrecorded, so the next try simply re-sends the same piece.
    const { etag }: { etag: string } = await withRetries(() => uploadVideoPart(jobId, uploadId, n, blob.slice((n - 1) * P, n * P), signal), signal);
    state = { ...state, parts: [...state.parts, { partNumber: n, etag }] };
    await save(state);
  }
  const { uploadId, parts } = state;
  const { key } = await withRetries(() => completeVideoUpload(jobId, uploadId, parts, signal), signal);
  return key;
}

/**
 * Uploads a job's condition video and records its row, after the job and its
 * photos already landed. Safe to rerun: when the row exists the clip is in, so
 * nothing is re-sent; the row is written only after the upload succeeded.
 *
 * Resumable: `upload` is where an earlier run got to and `save` is called after
 * every piece, so an interrupted clip continues from its last finished piece.
 * If R2 no longer has the upload (410) the clip starts over, once per run.
 * The caller clears the saved state once this resolves: a failed row write can
 * then rerun complete, which is idempotent on the Worker.
 */
export async function submitVideo(
  jobId: string,
  blob: Blob,
  opts: {
    upload?: VideoUpload | null;
    save?: (u: VideoUpload | null) => void | Promise<void>;
    /** Aborts the attempt in flight; the saved pieces stay, so a rerun resumes. */
    signal?: AbortSignal;
    /**
     * Manager/admin edit: overwrite whatever the slot holds (live, removed or
     * nothing) instead of treating an existing row as "already sent".
     */
    replace?: boolean;
  } = {},
): Promise<void> {
  if (!opts.replace) {
    const { data: existing, error: readError } = await supabase
      .from('photos')
      .select('id')
      .eq('job_id', jobId)
      .eq('kind', 'video');
    if (readError) throw readError;
    // Deliberately counts a removed (tombstoned) row too: a manager who removed
    // the clip must not have it re-sent from a worker's queue.
    if (existing?.length) return;
  }

  const save = opts.save ?? (() => {});
  const totalParts = Math.max(1, Math.ceil(blob.size / VIDEO_PART_BYTES));
  let upload: VideoUpload | null = null;
  if (resumable(opts.upload, blob.size)) upload = opts.upload;
  // Stale or foreign state: clear it so nothing (progress, the queue's attempt rule) reads it again.
  else if (opts.upload) await save(null);
  let restarted = false;
  let key: string;
  for (;;) {
    try {
      key = await sendVideoPieces(jobId, blob, upload, save, opts.signal);
      break;
    } catch (err) {
      // ponytail: a 404 from any /video/* call means the Worker predates (or was rolled back from)
      // the resumable routes, since web and Worker deploy separately. Send it the old way; remove
      // once the Worker is everywhere. One request, so allow it as long as its pieces would get.
      if (err instanceof HttpError && err.status === 404) {
        await save(null);
        key = await uploadPhoto(jobId, 'video', blob, totalParts * PIECE_TIMEOUT_MS);
        break;
      }
      if (!(err instanceof HttpError && err.status === 410) || restarted) throw err;
      restarted = true;
      upload = null;
      await save(null);
    }
  }

  if (opts.replace) return writeSlot(jobId, 'video', { r2_key: key, removed_at: null });
  const { error } = await supabase
    .from('photos')
    .upsert({ job_id: jobId, kind: 'video', r2_key: key }, { onConflict: 'job_id,kind', ignoreDuplicates: true });
  if (error) throw error;
}

export type SlotRow = { kind: PhotoKind; removed_at: string | null };

/**
 * Whether a slot holds media. A removed slot keeps a tombstoned row (removed_at
 * set) and /photo refuses it, so it must never be fetched. Plate and VIN tiles
 * were always shown without a row (legacy jobs), so for those "no row" still
 * means "try R2"; an extra or the video exists only with a live row.
 */
export function slotExists(rows: SlotRow[], kind: PhotoKind): boolean {
  const row = rows.find((r) => r.kind === kind);
  if (!row) return kind === 'plate' || kind === 'vin';
  return row.removed_at === null;
}

/**
 * Whether a slot offers Remove: it needs a live row to tombstone (a legacy
 * plate/VIN shown without one can only be replaced), and `keep` slots are
 * never removed (a worker's plate/VIN, 0035).
 */
export function slotRemovable(rows: SlotRow[], kind: PhotoKind, keep: readonly PhotoKind[] = []): boolean {
  return !keep.includes(kind) && rows.some((r) => r.kind === kind && r.removed_at === null);
}

/**
 * Upserts one slot's row live. Never ignoreDuplicates: that would turn a
 * replace into a silent no-op. Zero rows back means RLS refused it.
 */
async function writeSlot(jobId: string, kind: PhotoKind, fields: { r2_key: string; removed_at: null }) {
  const { data, error } = await supabase
    .from('photos')
    .upsert({ job_id: jobId, kind, ...fields }, { onConflict: 'job_id,kind' })
    .select('id');
  if (error) throw error;
  if (!data?.length) throw refused(`photo slot ${kind} was not saved`);
}

/** A zero-row write: RLS filtered the row out, which is a refusal like PostgREST's 42501. */
function refused(message: string): Error & { code: string } {
  return Object.assign(new Error(message), { code: '42501' });
}

/**
 * Whether a media change was refused (rather than failed in transit): the
 * Worker's 403 before the R2 put, PostgREST's 42501, or a zero-row write.
 * For a worker that means the 15-minute window has closed (0035).
 */
export function mediaRefused(err: unknown): boolean {
  if (err instanceof HttpError) return err.status === 403;
  return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === '42501';
}

/**
 * Manager/admin, or the job's worker inside its window (0035): adds or replaces
 * one media slot. The object overwrites the same R2 key; the row is (re)marked
 * live. The database logs a manager/admin change (never a worker's).
 */
export async function setMedia(jobId: string, kind: PhotoKind, blob: Blob): Promise<void> {
  if (kind === 'video') return submitVideo(jobId, blob, { replace: true });
  const key = await uploadPhoto(jobId, kind, blob);
  await writeSlot(jobId, kind, { r2_key: key, removed_at: null });
}

/**
 * Manager/admin, or the job's worker inside its window (0035; never plate/VIN):
 * clears a slot by tombstoning its row; the R2 object is left
 * to the 60-day lifecycle. Needs a row: a legacy plate/VIN with none can only
 * be replaced (which writes one). Zero rows back means nothing was removed.
 */
export async function removeMedia(jobId: string, kind: PhotoKind): Promise<void> {
  const { data, error } = await supabase
    .from('photos')
    .update({ removed_at: new Date().toISOString() })
    .eq('job_id', jobId)
    .eq('kind', kind)
    .select('id');
  if (error) throw error;
  if (!data?.length) throw refused(`photo slot ${kind} was not removed`);
}

/**
 * Writes a job's billing code / manager note to `job_billing` (migration 0023),
 * which only the site's managers and admins can access. Only passed fields change.
 */
export function saveBilling(jobId: string, fields: { billing_code?: string | null; manager_note?: string | null }) {
  return supabase.from('job_billing').upsert({ job_id: jobId, ...fields }, { onConflict: 'job_id' });
}

/**
 * The most recent earlier job with the same VIN or plate: any site, any time,
 * any service (0029). Returns only date, site and service: no money, no people.
 * Warn-only, so it never throws: offline, or any failure, is "no warning" and
 * the submit goes ahead (the database flags the job on insert regardless).
 * Blank values are never matched.
 */
export async function findPreviousJob(vehicle: { plate?: string | null; vin?: string | null }): Promise<PreviousJob | null> {
  const plate = vehicle.plate?.trim() || null;
  const vin = vehicle.vin?.trim() || null;
  if (!plate && !vin) return null;
  try {
    const { data, error } = await supabase.rpc('find_previous_job', { p_plate: plate, p_vin: vin });
    if (error) {
      console.warn('find_previous_job failed', error);
      return null;
    }
    return ((data ?? []) as PreviousJob[])[0] ?? null;
  } catch (e) {
    console.warn('find_previous_job failed', e);
    return null;
  }
}

/**
 * The job a manager/admin's duplicate flag points at (0029). Reads through a
 * function because the earlier job may be on another site, which jobs RLS hides.
 */
export async function fetchDuplicateSummary(jobId: string): Promise<PreviousJob | null> {
  const { data, error } = await supabase.rpc('duplicate_job_summary', { p_job_id: jobId });
  if (error) return null;
  return ((data ?? []) as PreviousJob[])[0] ?? null;
}

/* ------------------------------------------------------------------- crew */

/** Most co-workers a submitter may add. Mirrors jobs_guard_coworkers (0019). */
export const MAX_COWORKERS = 2;

/** Everyone on the job, submitter first. */
export function crewIds(job: Pick<Job, 'worker_id' | 'coworker_ids'>): string[] {
  return [job.worker_id, ...(job.coworker_ids ?? [])];
}

/** What this person is owed for this job. Postgres did the split — see 0019. */
export function shareFor(
  job: Pick<Job, 'worker_id' | 'submitter_share' | 'coworker_share'>,
  personId: string,
): number {
  return job.worker_id === personId ? job.submitter_share : job.coworker_share;
}

/**
 * The name shown for whoever did the car: a manager/admin's typed name (0040)
 * when there is one, since the account behind such a job is only the submitter's.
 */
export function submitterName(job: { worker_label?: string | null }, fallback: string): string {
  return job.worker_label || fallback;
}

/** What this person is owed for one service line of the job (0033: Postgres allocated the line shares). */
export function lineShareFor(
  job: Pick<Job, 'worker_id'>,
  line: Pick<JobServiceLine, 'submitter_share' | 'coworker_share'>,
  personId: string,
): number {
  return job.worker_id === personId ? line.submitter_share : line.coworker_share;
}

/* ------------------------------------------------------------ grid filters */

/** What the jobs grid narrows by. Every field is optional; absent means "any". */
export interface JobFilters {
  siteId?: string | null;
  /** Matches jobs this person submitted OR co-worked. */
  workerId?: string;
  /** One service or several: a job matches if it has ANY of them. An empty list means "any", same as absent. */
  serviceIds?: string[];
  /** Only jobs logged under this typed name (0040), exactly. Not for `jobs_carasso`, which has no worker_label. */
  workerLabel?: string;
  /** Local calendar days, `yyyy-mm-dd`, inclusive at both ends. */
  from?: string;
  to?: string;
  /** Raw box contents — sanitised here, never interpolated as typed. */
  search?: string;
  /** Only jobs still waiting for their reservation number. */
  missingBilling?: boolean;
  /**
   * Columns the term is matched against. The worker screen queries
   * `jobs_worker_view`, which has no billing_code, and PostgREST fails the whole
   * query on an unknown column, so the caller names its own.
   */
  searchColumns?: string[];
  /** Drops soft-deleted jobs. For views that expose `deleted_at` but do not filter it (jobs_worker_view). */
  excludeDeleted?: boolean;
  /** Only soft-deleted jobs (the admin's restore list). Not for `jobs_carasso`, which has no deleted_at. */
  onlyDeleted?: boolean;
}

// workerId goes into a PostgREST `or` string, so only a real UUID may (UUID, lib/listParams.ts).

const DEFAULT_SEARCH_COLUMNS = ['plate', 'vin', 'billing_code'];

/** The query-builder methods used here, declared structurally so tests can use a recorder. */
interface JobQuery<Q> {
  eq(column: string, value: string): Q;
  overlaps(column: string, values: string[]): Q;
  gte(column: string, value: string): Q;
  lte(column: string, value: string): Q;
  or(filter: string): Q;
  is(column: string, value: null): Q;
  not(column: string, operator: string, value: null): Q;
}

/** Applies the grid's filters to a jobs query, server-side so paging sees the right set. */
export function applyJobFilters<Q extends JobQuery<Q>>(query: Q, filters: JobFilters): Q {
  let q = query;
  if (filters.siteId) q = q.eq('site_id', filters.siteId);
  if (filters.excludeDeleted) q = q.is('deleted_at', null);
  if (filters.onlyDeleted) q = q.not('deleted_at', 'is', null);
  // PostgREST ANDs separate `or` params, so this composes with the search below.
  if (filters.workerId && UUID.test(filters.workerId))
    q = q.or(`worker_id.eq.${filters.workerId},coworker_ids.cs.{${filters.workerId}}`);
  // `eq`, never the `or` string above: the name is free text.
  if (filters.workerLabel) q = q.eq('worker_label', filters.workerLabel);
  // Every view the grids read carries `service_ids` (0033): any-match over all of a job's services.
  if (filters.serviceIds?.length) q = q.overlaps('service_ids', filters.serviceIds);

  if (filters.missingBilling) q = q.or('billing_code.is.null');

  // Dates are local calendar days; the column is a timestamptz, so each day is
  // widened to its full local span rather than compared against midnight UTC.
  if (filters.from) q = q.gte('created_at', new Date(`${filters.from}T00:00:00`).toISOString());
  if (filters.to) q = q.lte('created_at', new Date(`${filters.to}T23:59:59.999`).toISOString());

  /* A NULL column never matches `ilike`, which is right: a blank field is not a hit. */
  const term = searchTerm(filters.search ?? '');
  const columns = filters.searchColumns ?? DEFAULT_SEARCH_COLUMNS;
  if (term) q = q.or(columns.map((c) => `${c}.ilike.%${term}%`).join(','));

  return q;
}

/**
 * Worker filter options for staff: a site's people plus every admin, since an
 * admin can log a job at any site. No site: everyone. `null` if the read failed.
 */
export async function fetchFilterWorkers(siteId: string | null) {
  if (siteId && !UUID.test(siteId)) return null; // it goes into an `or` string below
  let q = supabase.from('users').select('id,name').order('name');
  if (siteId) q = q.or(`site_id.eq.${siteId},role.eq.admin`);
  const { data, error } = await q;
  return error ? null : (data ?? []);
}

/** The distinct typed worker names (0040) on a site's jobs, sorted. `null` if the read failed. */
export async function fetchWorkerLabels(siteId: string | null): Promise<string[] | null> {
  // ponytail: dedupes the newest 1000 labelled jobs (75 existed in Dec 2026); a distinct view if that fills up.
  let q = supabase
    .from('jobs_manager')
    .select('worker_label')
    .is('deleted_at', null)
    .not('worker_label', 'is', null)
    .order('created_at', { ascending: false })
    .limit(1000);
  if (siteId) q = q.eq('site_id', siteId);
  const { data, error } = await q;
  if (error) return null;
  return [...new Set((data ?? []).map((r) => r.worker_label as string))].sort((a, b) => a.localeCompare(b));
}

/**
 * Service filter options for staff (Jobs grid, Export). The catalog the job form
 * writes; a retired (inactive) service stays listed only if some job used it.
 * `null` if the read failed. Callers cache it per user (`jobs:services`).
 */
export async function fetchFilterServices() {
  const { data, error } = await supabase
    .from('services')
    .select('id,name_en,name_ru,name_he,active')
    .is('deleted_at', null)
    .order('sort_order');
  if (error) return null;
  const all = data ?? [];
  const retired = all.filter((s) => !s.active);
  const used = new Set(
    (
      await Promise.all(
        retired.map(async (s) => {
          // Any line on any job (0033), not just a job's first service.
          const { count } = await supabase
            .from('job_services')
            .select('job_id', { count: 'exact', head: true })
            .eq('service_id', s.id);
          return count === null || count > 0 ? s.id : null; // on error keep it: hiding a used service is worse
        }),
      )
    ).filter(Boolean),
  );
  return all.filter((s) => s.active || used.has(s.id));
}
