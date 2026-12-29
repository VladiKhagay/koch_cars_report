/**
 * The jobs grid, the screen that replaces the office spreadsheet. Search,
 * filters and paging all happen in Postgres (~3,000 jobs a month); TanStack
 * Table owns the column model and rendering, the database owns the row set.
 */
import Icon from '../components/Icon';
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { createColumnHelper, tableFeatures, useTable } from '@tanstack/react-table';
import { useAuth } from '../context/AuthContext';
import { supabase } from '../lib/supabase';
import { serviceName as localizedServiceName } from '../lib/serviceName';
import { serviceLabel, useServiceRowMode, type ServiceRowMode } from '../lib/serviceRows';
import { applyJobFilters, fetchDuplicateSummary, fetchFilterServices, fetchFilterWorkers, fetchWorkerLabels, saveBilling } from '../lib/jobs';
import {
  CARASSO_JOBS_VIEW,
  CARASSO_JOB_COLUMNS,
  fetchAppSettings,
  fetchCarassoCrew,
  fetchCarassoServices,
} from '../lib/carasso';
import { useSiteScope } from '../lib/useSiteScope';
import { getSiteChoice, setSiteChoice } from '../lib/siteChoice';
import { staffNames, useStaff } from '../lib/useStaff';
import { FROM_LIST, LABEL_PREFIX, readDate, readIds, readPage, readWorker, useListParams } from '../lib/listParams';
import { cached } from '../lib/lookupCache';
import { useMainScrollRestore } from '../lib/useMainScroll';
import type { AppUser, CarassoJob, PreviousJob, Service } from '../lib/types';
import { describePreviousJob } from '../components/previousJob';
import { carassoRow, deletedScope, gridColumnPlan, gridCrew, gridRows, managerRow, type JobRow } from './jobsGrid';
import BillingInput from '../components/BillingInput';
import StatusBanner from '../components/StatusBanner';
import {
  CellMuted,
  CellTitle,
  Table,
  TableCard,
  TBody,
  Td,
  Th,
  THead,
  Tr,
  TrExpanded,
} from '../components/DataTable';
import {
  Badge,
  Button,
  ConfirmPanel,
  EmptyState,
  IconButton,
  Group,
  Page,
  PageHeading,
  SearchField,
  Select,
  Skeleton,
  DateInput,
} from '../components/ui';
import { formatDate, DAY_MONTH } from '../lib/formatDate';

const PAGE_SIZE = 50;

/** Stable identity: a fresh `[]` fallback would invalidate the table's models. */
const NO_ROWS: JobRow[] = [];

/** Filter labels above the toolbar; same type as every other field label (`<label>`, not `Field`, to keep one flex row). */
const filterLabelClass = 'mb-2 block text-sm font-medium text-ink-700';

/** No row models: sorting, filtering and paging are server-side. */
const features = tableFeatures({});
const helper = createColumnHelper<typeof features, JobRow>();

/** Everything the cells call back into. Held in a ref so `columns` stays stable. */
interface Handlers {
  saveBillingCode: (job: JobRow, value: string) => Promise<boolean>;
  openDuplicate: (jobId: string) => void;
  siteName: (id: string) => string;
  serviceName: (job: JobRow) => string;
  /** Everyone on the job ("Dana, Avi"), and who logged it when that is someone else (0040). */
  crew: (job: JobRow) => ReturnType<typeof gridCrew>;
  locale: string;
}

/* ------------------------------------------------------------------- cells */

function BillingCell({ job, handlers }: { job: JobRow; handlers: React.RefObject<Handlers> }) {
  return (
    <BillingInput
      committed={job.billing_code ?? ''}
      resetKey={job.id}
      onSave={(value) => handlers.current.saveBillingCode(job, value)}
    />
  );
}

/* ----------------------------------------------------------------- columns */

function buildColumns(
  t: (key: string, values?: Record<string, string>) => string,
  handlers: React.RefObject<Handlers>,
  plan: ReturnType<typeof gridColumnPlan>,
) {
    /* `helper.columns` keeps each column's value type attached to its renderer;
       a plain array widens them to `unknown`. The optional column is dropped afterwards. */
  const cols = helper.columns([
    helper.accessor('created_at', {
      id: 'date',
      header: () => t('jobs.date'),
      cell: ({ getValue }) => {
        const d = new Date(getValue());
        return (
          <span className="whitespace-nowrap">
            <CellTitle>
              {formatDate(d, handlers.current.locale, DAY_MONTH)}
            </CellTitle>{' '}
            <CellMuted>
              {d.toLocaleTimeString(handlers.current.locale, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })}
            </CellMuted>
          </span>
        );
      },
    }),
    helper.accessor('site_id', {
      id: 'site',
      header: () => t('jobs.site'),
      cell: ({ getValue }) => (
        <span className="whitespace-nowrap">
          <CellMuted>{handlers.current.siteName(getValue())}</CellMuted>
        </span>
      ),
    }),
    helper.accessor((row) => handlers.current.crew(row), {
      id: 'worker',
      header: () => t('jobs.worker'),
      // The submitter gets a line of its own that never wraps: inline, it made the row twice as tall.
      cell: ({ getValue }) => {
        const { names, loggedBy } = getValue();
        return (
          <>
            <CellMuted>{names}</CellMuted>
            {loggedBy && (
              <span className="block whitespace-nowrap text-xs text-ink-600">{t('jobs.loggedBy', { submitter: loggedBy })}</span>
            )}
          </>
        );
      },
    }),
    helper.accessor('plate', {
      id: 'plate',
      header: () => t('jobs.plate'),
      // The plate is the handle on the record, so it is also the way into it.
      // A job may have no plate at all (see the vin column's own note).
      cell: ({ row, getValue }) => (
        <Link
          to={`/jobs/${row.original.id}`}
          state={FROM_LIST}
          // Struck through when deleted: the badge's column can be scrolled out of view.
          className={`whitespace-nowrap underline-offset-2 ${row.original.deleted_at ? 'line-through' : 'hover:underline'}`}
        >
          <CellTitle mono>{getValue() ?? '—'}</CellTitle>
        </Link>
      ),
    }),
    helper.accessor('vin', {
      id: 'vin',
      header: () => t('jobs.vin'),
      // A job may have no VIN at all. An em dash says "not recorded"; an empty
      // cell reads as a rendering fault.
      cell: ({ getValue }) => <CellMuted mono>{getValue() ?? '—'}</CellMuted>,
    }),
    helper.accessor((row) => handlers.current.serviceName(row), {
      id: 'service',
      header: () => t('jobs.service'),
      cell: ({ getValue }) => <CellMuted>{getValue()}</CellMuted>,
    }),
    helper.accessor('billing_code', {
      id: 'billing',
      header: () => t('jobs.billingCode'),
      cell: ({ row }) =>
        plan.editBilling && !row.original.deleted_at ? (
          <BillingCell job={row.original} handlers={handlers} />
        ) : (
          <CellMuted mono>{row.original.billing_code ?? '—'}</CellMuted>
        ),
    }),
    helper.display({
      id: 'flags',
      header: () => t('jobs.flags'),
      // In "separate" a job spans several rows: the flag (and its panel) sits on the first only.
      // A deleted job says so instead: its panel would only offer to delete it again.
      cell: ({ row, table }) =>
        row.original.deleted_at ? (
          <Badge tone="danger" icon="trash">{t('jobDetail.deleted')}</Badge>
        ) : row.original.duplicate_of_job_id &&
        (row.index === 0 || table.getRowModel().rows[row.index - 1]?.original.id !== row.original.id) ? (
          <IconButton
            icon="alertTriangle"
            label={t('jobs.duplicateAction')}
            className="border-warn-200 bg-warn-50 text-warn-700 pointer-fine:size-8"
            onClick={() => handlers.current.openDuplicate(row.original.id)}
          />
        ) : null,
    }),
  ]);

  // Only an admin (or a multi-site Carasso user) sees more than one site; for
  // everyone else the column would be the same string repeated 50 times.
  return cols.filter(
    (c) => (c.id !== 'site' || plan.site) && (c.id !== 'worker' || plan.worker) && (c.id !== 'flags' || plan.flags),
  );
}

/* -------------------------------------------------------------------- page */

export default function Jobs() {
  const { t, i18n } = useTranslation();
  const { appUser } = useAuth();
  const { sites, siteId, canSwitch, sitesLoaded } = useSiteScope();
  const isCarasso = appUser?.role === 'carasso';
  const navigate = useNavigate();
  /* Grouped or separate rows: an admin choice. Everyone else always reads one
     row per job, whatever an admin left stored in this browser. */
  const [storedRowMode, setRowMode] = useServiceRowMode();
  const rowMode: ServiceRowMode = appUser?.role === 'admin' ? storedRowMode : 'grouped';
  /* Fail safe: names stay hidden for Carasso until the setting has been read.
     The first load waits for it, so a `worker` in the URL isn't queried once
     ignored and then again applied. */
  const [hideNames, setHideNames] = useState(true);
  const [settingsReady, setSettingsReady] = useState(!isCarasso);
  useEffect(() => {
    if (isCarasso)
      void fetchAppSettings()
        .then((s) => setHideNames(s.hideWorkerNames))
        .finally(() => setSettingsReady(true));
  }, [isCarasso]);

  const [rows, setRows] = useState<JobRow[]>(NO_ROWS);
  const [total, setTotal] = useState(0);

  // Filters and page live in the URL (lib/listParams), so they survive the trip
  // into a job and back, and the dashboard can link straight to "this day's jobs
  // without a reservation number" or "this plate, any date". The site does not:
  // an admin's pick is remembered per user instead (ADR-0008).
  const [params, update] = useListParams();
  const updateRef = useRef(update);
  updateRef.current = update;
  const search = params.get('q') ?? '';
  const missingBilling = params.get('billing') === 'missing';
  // The list a deleted job is restored from.
  const { onlyDeleted: showDeleted, excludeDeleted } = deletedScope(appUser?.role, params.get('deleted'));
  const workerParam = readWorker(params.get('worker'));
  const serviceFilter = readIds(params.get('svc'))[0] ?? '';
  const from = readDate(params.get('from'));
  const to = readDate(params.get('to'));
  const page = readPage(params);
  const [filtersOpen, setFiltersOpen] = useState(
    Boolean(search || missingBilling || showDeleted || workerParam.workerId || workerParam.workerLabel || serviceFilter || from || to),
  );

  /* Paging swapped the rows out from under the reader: you pressed Next at the
     bottom of fifty rows and stayed at the bottom, now looking at row 50 of the
     next page. Send them back to the first row. */
  const goToPage = useCallback(
    (next: (p: number) => number) => {
      const p = next(page);
      update({ page: p > 0 ? String(p + 1) : null }, { keepPage: true });
      const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      // The shell scrolls <main>, not the window.
      document.getElementById('main')?.scrollTo({ top: 0, behavior: reduce ? 'auto' : 'smooth' });
    },
    [page, update],
  );
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [workers, setWorkers] = useState<Pick<AppUser, 'id' | 'name'>[]>([]);
  const [workerLabels, setWorkerLabels] = useState<string[]>([]);
  const [services, setServices] = useState<Pick<Service, 'id' | 'name_en' | 'name_ru' | 'name_he'>[]>([]);

  // The search box is local so it stays responsive; it reaches the URL (and so
  // the loader, debounced again below) once typing pauses.
  const [term, setTerm] = useState(search);
  /* The last q this box wrote: its own echo must not overwrite a keystroke
     typed between the write and its commit. Anything else (Back, Clear) syncs. */
  const lastWrittenRef = useRef<string | null>(null);
  useEffect(() => {
    if (search === lastWrittenRef.current) {
      lastWrittenRef.current = null;
      return;
    }
    setTerm(search);
  }, [search]);
  useEffect(() => {
    if (term === search) return;
    const id = setTimeout(() => {
      lastWrittenRef.current = term;
      update({ q: term || null });
    }, 150);
    return () => clearTimeout(id);
  }, [term, search, update]);

  // `site` is '' for "every site", which only an admin can choose.
  const [siteFilter, setSiteFilterState] = useState<string | null>(null);
  const setSiteFilter = (id: string) => {
    setSiteFilterState(id);
    update({}); // a new site is a new list: back to page 1
    if (appUser && canSwitch) setSiteChoice(appUser.id, id);
  };

  // The duplicate panel: which row is open, and the job it is a duplicate of.
  const [dupeFor, setDupeFor] = useState<string | null>(null);
  const [deleteFailed, setDeleteFailed] = useState(false);
  /** `null` = still loading, `'missing'` = the original can't be read. */
  const [original, setOriginal] = useState<PreviousJob | 'missing' | null>(null);

  // Managers are pinned to their own site; admins start there and may widen.
  useEffect(() => {
    if (siteFilter !== null || !siteId) return;
    // The last pick ('' = all sites) wins over the home site, if it still exists.
    const saved = appUser && canSwitch ? getSiteChoice(appUser.id) : null;
    setSiteFilterState(saved === '' || sites.some((x) => x.id === saved) ? saved : siteId);
  }, [siteId, siteFilter, sites, appUser, canSwitch]);

  const effectiveSite = canSwitch ? siteFilter : siteId;
  // null (not resolved yet / all) and '' (all sites) are the same query.
  const siteKey = effectiveSite ?? '';
  /* Whether the site a switching user opens on is known. Until then the rows
     would be for the wrong site: no load, and no scroll restore spent on them.
     A user with no site resolves once the (cached) site list is read, so
     nobody waits forever. */
  const siteResolved = !canSwitch || siteFilter !== null || (sitesLoaded && !siteId);

  const showSiteFilter = canSwitch && (!isCarasso || sites.length > 1);
  const plan = useMemo(
    () => gridColumnPlan({ isCarasso, showSite: showSiteFilter, hideNames }),
    [isCarasso, showSiteFilter, hideNames],
  );
  // No worker filter while Carasso may not see names, whatever the URL says.
  const workerFilter = plan.worker ? workerParam.workerId : '';
  // Carasso's view has no worker_label column; filtering on it would fail the whole query.
  const labelFilter = isCarasso ? '' : workerParam.workerLabel;

  /* Keyboard: `/` jumps to search, `[` and `]` page. Ignored while typing, so a
     plate with none of these in it is never interrupted. */
  const lastPageRef = useRef(0);
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const el = e.target as HTMLElement;
      if (e.metaKey || e.ctrlKey || e.altKey || el.matches('input, textarea, select, [contenteditable]')) return;
      if (e.key === '/') {
        e.preventDefault();
        document.querySelector<HTMLInputElement>('main input[type="search"]')?.focus();
      } else if (e.key === '[') goToPage((p) => Math.max(0, p - 1));
      else if (e.key === ']') goToPage((p) => Math.min(lastPageRef.current, p + 1));
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [goToPage]);

  /* --------------------------------------------------------------- loading */

    /* Deliberately not gated on the site list: RLS already scopes a manager, and
       waiting for a site id would leave a user with no site on a skeleton forever. */
  const seqRef = useRef(0);
  const load = useCallback(async () => {
    const seq = ++seqRef.current;
    setLoading(true);
    setFailed(false);

    /* Carasso reads the whitelisting view (no pay, no notes, no duplicate flag; the
       database scopes it to their sites). Everyone else reads jobs_manager. */
    const base = isCarasso
      ? supabase.from(CARASSO_JOBS_VIEW).select(CARASSO_JOB_COLUMNS, { count: 'exact' })
      : supabase
          .from('jobs_manager')
          .select('*, worker:users!jobs_worker_id_fkey(id,name)', {
            count: 'exact',
          });
    const q = applyJobFilters(
      base
        .order('created_at', { ascending: false })
        .range(page * PAGE_SIZE, page * PAGE_SIZE + PAGE_SIZE - 1),
      {
        siteId: siteKey,
        workerId: workerFilter,
        workerLabel: labelFilter,
        serviceIds: serviceFilter ? [serviceFilter] : undefined,
        from,
        to,
        search,
        missingBilling,
        excludeDeleted,
        onlyDeleted: showDeleted,
      },
    );

    const { data, count, error } = await q;
    // An older request answering late must not overwrite the current rows.
    if (seq !== seqRef.current) return;
    /* A page past the end (a stale link, or garbage): back to page 1, one
       corrective fetch, without flashing the error state. */
    if (page > 0 && (error?.code === 'PGRST103' || (!error && !data?.length))) {
      updateRef.current({ page: null });
      return;
    }
    if (error) {
      setFailed(true);
      setRows(NO_ROWS);
    } else {
      setRows(
        isCarasso
          ? ((data ?? []) as unknown as CarassoJob[]).map(carassoRow)
          : ((data ?? []) as unknown as Parameters<typeof managerRow>[0][]).map(managerRow),
      );
      setTotal(count ?? 0);
    }
    setLoading(false);
  }, [page, isCarasso, siteKey, workerFilter, labelFilter, serviceFilter, from, to, search, missingBilling, showDeleted, excludeDeleted]);

  // Debounced so typing a plate doesn't fire a query per keystroke. (Every
  // filter change clears the page in the same URL write, so it is one load.)
  useEffect(() => {
    if (!settingsReady || !siteResolved) return;
    const id = setTimeout(() => void load(), 250);
    const seq = seqRef; // a request counter, not a DOM node: the live value is the point
    return () => {
      clearTimeout(id);
      // The view changed: a response still in flight for the old one is stale.
      seq.current++;
    };
  }, [load, settingsReady, siteResolved]);

  useMainScrollRestore(!loading && siteResolved);

  // The worker filter lists the people who can appear in the current scope.
  const userId = appUser?.id;
  useEffect(() => {
    // Carasso: their own crews only, and nothing while names are hidden.
    if (!userId || (isCarasso && hideNames)) {
      setWorkers([]);
      return;
    }
    if (!siteResolved) return; // else an admin loads every site's list first, then their own
    let live = true;
    const site = effectiveSite || null;
    void (
      isCarasso
        ? cached(userId, 'jobs:workers:carasso', fetchCarassoCrew)
        : cached(userId, `jobs:workers:${site ?? ''}`, () => fetchFilterWorkers(site))
    ).then((list) => live && setWorkers(list ?? []));
    if (!isCarasso)
      void cached(userId, `jobs:workerLabels:${site ?? ''}`, () => fetchWorkerLabels(site)).then(
        (list) => live && setWorkerLabels(list ?? []),
      );
    return () => {
      live = false;
    };
  }, [userId, effectiveSite, siteResolved, isCarasso, hideNames]);

    /* The service filter reads the same catalog the job form writes. A retired
       (inactive) service stays listed only if some job used it: this grid is read
       backwards through history, but a service nobody ever logged is just noise. */
  useEffect(() => {
    if (!userId) return;
    let live = true;
    // Cached with its per-retired-service counts: those run once per user, not per visit.
    void (isCarasso ? cached(userId, 'jobs:services:carasso', fetchCarassoServices) : cached(userId, 'jobs:services', fetchFilterServices)).then(
      (list) => live && setServices(list ?? []),
    );
    return () => {
      live = false;
    };
  }, [userId, isCarasso]);

  /* --------------------------------------------------------------- actions */

  const siteName = useCallback(
    (id: string) => sites.find((s) => s.id === id)?.name ?? '—',
    [sites],
  );

  const serviceName = useCallback(
    (job: JobRow): string => serviceLabel(job.services, i18n.language) || '—',
    [i18n.language],
  );

  // Carasso reads crew names from jobs_carasso and may not call list_staff.
  const staff = useStaff(!isCarasso);
  const crew = useCallback(
    (job: JobRow) => gridCrew(job, staffNames(staff, job.coworker_ids ?? [])),
    [staff],
  );

  const saveBillingCode = useCallback(
    async (job: JobRow, value: string) => {
      if (!appUser) return false;
      const billing_code = value || null;
      const { error } = await saveBilling(job.id, { billing_code });
      if (error) return false;
      // Patch in place instead of refetching: a reload would move the row out
      // from under a manager who is typing down the column.
      setRows((prev) => prev.map((r) => (r.id === job.id ? { ...r, billing_code } : r)));
      return true;
    },
    [appUser],
  );

  const openDuplicate = useCallback((jobId: string) => {
    setOriginal(null);
    setDeleteFailed(false);
    setDupeFor((current) => (current === jobId ? null : jobId));
  }, []);

    /* Fetch the earlier job's date, site and service when the panel opens. The
       earlier job may be on another site or gone; that resolves to `missing`
       rather than `null`, which would look like loading forever. */
  useEffect(() => {
    if (!dupeFor) return;
    let cancelled = false;
    void fetchDuplicateSummary(dupeFor).then((summary) => {
      if (!cancelled) setOriginal(summary ?? 'missing');
    });
    return () => {
      cancelled = true;
    };
  }, [dupeFor]);

  async function deleteCopy(job: JobRow) {
    if (!appUser) return;
    const res = await supabase
      .from('jobs')
      .update({ deleted_at: new Date().toISOString() })
      .eq('id', job.id)
      .select('id');
    // Zero rows back is RLS quietly refusing: keep the panel and the row.
    if (res.error || !res.data?.length) {
      setDeleteFailed(true);
      return;
    }
    setDupeFor(null);
    setRows((prev) => prev.filter((r) => r.id !== job.id));
    setTotal((n) => Math.max(0, n - 1));
  }

  /* ----------------------------------------------------------------- table */

  const handlers = useRef<Handlers>({
    saveBillingCode,
    openDuplicate,
    siteName,
    serviceName,
    crew,
    locale: i18n.language,
  });
  // Refreshed every render, but the ref identity never changes — so `columns`
  // below can be built once and still call the current closures.
  handlers.current = { saveBillingCode, openDuplicate, siteName, serviceName, crew, locale: i18n.language };

  const columns = useMemo(() => buildColumns(t, handlers, plan), [t, plan]);

  /* What is drawn: the fetched page, one row per service in "separate". */
  const shownRows = useMemo(() => gridRows(rows, rowMode), [rows, rowMode]);
  const table = useTable({ features, columns, data: shownRows });
  /** In "separate" a job spans several rows; its duplicate panel opens under the first. */
  const firstOfJob = (i: number) => i === 0 || shownRows[i - 1].id !== shownRows[i].id;

  /** The "is this a duplicate?" panel — shared by the table row and the phone card. */
  const duplicatePanel = (job: JobRow) => (
    <>
      {original === null ? (
        <Skeleton className="h-24 w-full" />
      ) : original === 'missing' ? (
        // Still offer the delete: the flag is on this row, and the
        // manager can see the row it flags even if we can't.
        <ConfirmPanel
          icon="trash"
          question={t('jobs.duplicateUnknown')}
          confirmLabel={t('jobs.deleteCopy')}
          onConfirm={() => void deleteCopy(job)}
          onCancel={() => setDupeFor(null)}
        />
      ) : (
        <ConfirmPanel
          icon="trash"
          question={t('jobs.duplicateQuestion', describePreviousJob(original, i18n.language))}
          confirmLabel={t('jobs.deleteCopy')}
          onConfirm={() => void deleteCopy(job)}
          onCancel={() => setDupeFor(null)}
        />
      )}
      {deleteFailed && (
        <div className="mt-3">
          <StatusBanner tone="error" live>
            {t('jobs.saveFailed')}
          </StatusBanner>
        </div>
      )}
    </>
  );

  /* A pick kept from another site must stay visible in the box: a select whose
     value has no option shows "All workers" over a filtered list. */
  const picked = workerFilter && !workers.some((w) => w.id === workerFilter) && staff.find((s) => s.id === workerFilter);
  const workerOptions = picked ? [picked, ...workers] : workers;
  const labelOptions = labelFilter && !workerLabels.includes(labelFilter) ? [labelFilter, ...workerLabels] : workerLabels;

  const columnCount = columns.length;
  const lastPage = Math.max(0, Math.ceil(total / PAGE_SIZE) - 1);
  lastPageRef.current = lastPage;
  const firstShown = total === 0 ? 0 : page * PAGE_SIZE + 1;
  const lastShown = Math.min(total, page * PAGE_SIZE + rows.length);
  const filtered = Boolean(
    search || missingBilling || showDeleted || workerFilter || labelFilter || serviceFilter || from || to || (showSiteFilter && (siteFilter ?? '') !== (siteId ?? '')),
  );

  return (
    <Page width="full">
      <PageHeading
        lead={isCarasso ? t('jobs.leadReadOnly') : t('jobs.lead')}
        // Managers/admins log a car for a worker from here (0040); on an admin's phone it is the only way in.
        action={
          isCarasso ? undefined : (
            <Button icon="plus" onClick={() => navigate('/new')}>
              {t('jobs.newJob')}
            </Button>
          )
        }
      >
        {t('jobs.title')}
      </PageHeading>

      {/* The table, the states it can be in, and its pager. */}
      <Group>
        {showDeleted && <StatusBanner tone="warning">{t('jobs.deletedNotice')}</StatusBanner>}
        <TableCard
          stickyHeader
          toolbar={
            <div className="space-y-2">
              <SearchField value={term} onChange={setTerm} label={t('jobs.search')} />

              {/* On a phone the six filters were half a screen before the first job:
                  they sit behind one toggle, open by default from `sm` up. */}
              <button
                type="button"
                aria-expanded={filtersOpen}
                aria-controls="jobs-filters"
                onClick={() => setFiltersOpen((o) => !o)}
                className="inline-flex min-h-tap items-center gap-2 rounded-lg px-2 text-sm font-semibold text-ink-800 hover:bg-ink-100 sm:hidden"
              >
                <Icon name="chevronDown" size={18} className={filtersOpen ? 'rotate-180' : ''} />
                {t('stats.filters')}
                {filtered && <Badge tone="info">{t('jobs.filtersActive')}</Badge>}
              </button>

              <div id="jobs-filters" className={`${filtersOpen ? 'flex' : 'hidden'} flex-wrap items-end gap-2 sm:flex`}>
                {/* The two name-carrying filters take the full width on a
                    phone. Sharing a 360px row gave each about 160px, which
                    truncates a site or worker name — and a dropdown you have
                    to open to find out what it says is not a filter. The dates
                    are fixed-width by nature and stay paired. */}
                {showSiteFilter && (
                  <label className="basis-full sm:min-w-40 sm:flex-1 sm:basis-auto">
                    <span className={filterLabelClass}>{t('jobs.site')}</span>
                    <Select value={siteFilter ?? ''} onChange={(e) => setSiteFilter(e.target.value)}>
                      <option value="">{t('jobs.allSites')}</option>
                      {sites.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                    </Select>
                  </label>
                )}

                {plan.worker && (
                <label className="basis-full sm:min-w-40 sm:flex-1 sm:basis-auto">
                  <span className={filterLabelClass}>{t('jobs.worker')}</span>
                  <Select value={labelFilter ? LABEL_PREFIX + labelFilter : workerFilter} onChange={(e) => update({ worker: e.target.value })}>
                    <option value="">{t('jobs.allWorkers')}</option>
                    {workerOptions.map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.name}
                      </option>
                    ))}
                    {labelOptions.length > 0 && (
                      <optgroup label={t('jobs.noAccount')}>
                        {labelOptions.map((name) => (
                          <option key={name} value={LABEL_PREFIX + name}>
                            {name}
                          </option>
                        ))}
                      </optgroup>
                    )}
                  </Select>
                </label>
                )}

                {/* Service names run as long as site and worker names do, so
                    this filter gets the same full-width-on-a-phone treatment
                    rather than being squeezed in beside the dates. */}
                <label className="basis-full sm:min-w-40 sm:flex-1 sm:basis-auto">
                  <span className={filterLabelClass}>{t('jobs.service')}</span>
                  <Select value={serviceFilter} onChange={(e) => update({ svc: e.target.value })}>
                    <option value="">{t('jobs.allServices')}</option>
                    {services.map((s) => (
                      <option key={s.id} value={s.id}>
                        {localizedServiceName(s, i18n.language)}
                      </option>
                    ))}
                  </Select>
                </label>

                <label className="min-w-36 flex-1 sm:min-w-40">
                  <span className={filterLabelClass}>{t('jobs.from')}</span>
                  <DateInput value={from} onChange={(e) => update({ from: e.target.value })} />
                </label>

                <label className="min-w-36 flex-1 sm:min-w-40">
                  <span className={filterLabelClass}>{t('jobs.to')}</span>
                  <DateInput value={to} onChange={(e) => update({ to: e.target.value })} />
                </label>

                {/* A view setting, not a filter: it never counts as "filtered" and
                    Clear filters leaves it alone. Admin only. */}
                {appUser?.role === 'admin' && (
                  <label className="basis-full sm:min-w-40 sm:flex-1 sm:basis-auto">
                    <span className={filterLabelClass}>{t('jobs.serviceRows')}</span>
                    <Select value={rowMode} onChange={(e) => setRowMode(e.target.value as ServiceRowMode)}>
                      <option value="grouped">{t('jobs.grouped')}</option>
                      <option value="separate">{t('jobs.separate')}</option>
                    </Select>
                  </label>
                )}

                {/* The dashboard's "missing reservation number" badge lands here. */}
                <label className="inline-flex min-h-control items-center gap-2 text-sm font-medium text-ink-700">
                  <input
                    type="checkbox"
                    checked={missingBilling}
                    onChange={(e) => update({ billing: e.target.checked ? 'missing' : null })}
                    className="size-5 accent-ink-900"
                  />
                  {t('jobs.onlyMissingBilling')}
                </label>

                {appUser?.role === 'admin' && (
                  <label className="inline-flex min-h-control items-center gap-2 text-sm font-medium text-ink-700">
                    <input
                      type="checkbox"
                      checked={showDeleted}
                      onChange={(e) => update({ deleted: e.target.checked ? '1' : null })}
                      className="size-5 accent-ink-900"
                    />
                    {t('jobs.onlyDeleted')}
                  </label>
                )}

                {filtered && (
                  <Button
                    variant="secondary"
                    icon="x"
                    onClick={() => {
                      // One URL write (page included), so one load.
                      setTerm('');
                      update({ q: null, billing: null, deleted: null, worker: null, svc: null, from: null, to: null });
                      // Not remembered (ADR-0008 setSiteChoice untouched): the next visit opens on the saved pick.
                      if (showSiteFilter) setSiteFilterState(siteId);
                    }}
                  >
                    {t('jobs.clearFilters')}
                  </Button>
                )}
              </div>
            </div>
          }
        >
          <Table minWidth={isCarasso ? 68 : 72}>
            <THead>
              {table.getHeaderGroups().map((group) => (
                <tr key={group.id}>
                  {group.headers.map((header) => (
                    <Th key={header.id} align={header.column.id === 'flags' ? 'end' : 'start'}>
                      {header.isPlaceholder ? null : <table.FlexRender header={header} />}
                    </Th>
                  ))}
                </tr>
              ))}
            </THead>
            <TBody>
              {loading &&
                rows.length === 0 &&
                Array.from({ length: 6 }).map((_, i) => (
                  <Tr key={`skeleton-${i}`}>
                    {Array.from({ length: columnCount }).map((__, j) => (
                      <Td key={j}>
                        <Skeleton className="h-4 w-full" />
                      </Td>
                    ))}
                  </Tr>
                ))}

              {/* A row and its duplicate panel are two <tr>s that belong together —
                  a Fragment keys them as one unit without wrapping them in an
                  element <tbody> would reject. */}
              {table.getRowModel().rows.map((row, i) => (
                <Fragment key={row.id}>
                <Tr active={dupeFor === row.original.id}>
                  {row.getAllCells().map((cell) => (
                    <Td key={cell.id} align={cell.column.id === 'flags' ? 'end' : 'start'}>
                      <table.FlexRender cell={cell} />
                    </Td>
                  ))}
                </Tr>

                {dupeFor === row.original.id && firstOfJob(i) && (
                  <TrExpanded colSpan={columnCount}>{duplicatePanel(row.original)}</TrExpanded>
                )}
                </Fragment>
              ))}
            </TBody>
          </Table>
        </TableCard>

        {failed && (
          <EmptyState icon="alertCircle" title={t('common.error')} action={<Button icon="sync" onClick={() => void load()}>{t('common.retry')}</Button>} />
        )}

        {!loading && !failed && total === 0 && (
          <EmptyState
            icon={filtered ? 'search' : 'clipboard'}
            title={filtered ? t('jobs.noMatchesTitle') : t('jobs.emptyTitle')}
            body={filtered ? t('jobs.noMatchesBody') : t('jobs.emptyBody')}
          />
        )}

        {total > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-ink-600" role="status" aria-live="polite">
              {t('jobs.showing', { first: firstShown, last: lastShown, total })}
            </p>
            <div className="flex items-center gap-2">
              <Button
                variant="secondary"
                icon="chevronLeft"
                disabled={page === 0 || loading}
                onClick={() => goToPage((p) => Math.max(0, p - 1))}
              >
                {t('jobs.prev')}
              </Button>
              <span className="text-sm font-medium tabular-nums text-ink-700">
                {t('jobs.pageOf', { page: page + 1, pages: lastPage + 1 })}
              </span>
              <Button
                variant="secondary"
                icon="chevronRight"
                disabled={page >= lastPage || loading}
                onClick={() => goToPage((p) => Math.min(lastPage, p + 1))}
              >
                {t('jobs.next')}
              </Button>
            </div>
          </div>
        )}
      </Group>
    </Page>
  );
}
