import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../context/AuthContext';
import { supabase } from '../lib/supabase';
import { useSiteScope } from '../lib/useSiteScope';
import {
  REPORT_SHEET_NAME,
  SHEET_NAMES,
  buildCustomerReport,
  buildWorkerPaymentReport,
  customerReportFileName,
  exportLocale,
  exportService,
  type ExportJob,
} from '../lib/exports';
import { useServiceRowMode, type ServiceRowMode } from '../lib/serviceRows';
import { downloadWorkbook } from '../lib/excelFile';
import { useExportLang } from '../components/useExportLang';
import {
  CARASSO_JOBS_VIEW,
  CARASSO_JOB_COLUMNS,
  fetchAppSettings,
  fetchCarassoServices,
  saveCustomerReportLayout,
} from '../lib/carasso';
import { availableColumns, type ColumnConfig, type ExportLang } from '../lib/reportConfig';
import { staffNames, useStaff } from '../lib/useStaff';
import type { AppUser, CarassoJob, Service } from '../lib/types';
import ReportColumns from '../components/ReportColumns';
import StatusBanner from '../components/StatusBanner';
import Icon from '../components/Icon';
import WorkerPicker from '../components/WorkerPicker';
import {
  customerRows,
  mergeColumnSubset,
  narrowCarassoJob,
  onlyLines,
  paymentJobs,
  paymentJobsFilter,
  type PaymentFetchedJob,
} from './exportColumns';
import { applyJobFilters, fetchFilterServices, submitterName } from '../lib/jobs';
import { cached } from '../lib/lookupCache';
import { serviceName } from '../lib/serviceName';
import ServiceChips from '../components/ServiceChips';
import {
  Button,
  Card,
  Field,
  Page,
  PageHeading,
  SectionHeading,
  Select,
  DateInput,
} from '../components/ui';
import { formatDate, LONG_DATE } from '../lib/formatDate';

function todayIso() {
  return new Date().toISOString().slice(0, 10);
}

/** Rows per request: PostgREST caps a response (1,000 by default) and a multi-site month is bigger. */
const CHUNK = 1000;

/** The payment sheet's fields. Admin only, read from jobs_manager, which carries the pay. */
const PAYMENT_FIELDS =
  'created_at, plate, vin, brand, billing_code, worker_price,' +
  ' worker_id, coworker_ids, submitter_share, coworker_share,' +
  ' worker:users!jobs_worker_id_fkey(name), site:sites(name), services';

/** A manager's customer report: no pay and (not being readable to them) no client prices. */
const MANAGER_REPORT_FIELDS =
  'created_at, plate, vin, brand, billing_code, worker_note, worker_id, coworker_ids, worker_label,' +
  ' worker:users!jobs_worker_id_fkey(name), site:sites(name), services';

type FetchedJob = PaymentFetchedJob;

type ReportKind = 'customer' | 'payments';

/** The last export's outcome, tagged with its button so the banner renders under the right report. */
type Result = ({ kind: 'empty' } | { kind: 'done'; file: string } | { kind: 'error' }) & {
  for: ReportKind;
};

/** The span a report will cover, stated above its download button; weighted as configuration, not help text. */
function PeriodLine({ children }: { children: ReactNode }) {
  return (
    <p className="flex items-start gap-2 rounded-lg bg-ink-50 px-3 py-2 text-sm font-medium text-ink-700">
      <Icon name="calendar" size={16} className="mt-0.5 shrink-0" />
      <span>{children}</span>
    </p>
  );
}

/** The outcome of an export, rendered under the button that ran it. */
function ResultBanner({ result, emptyMessage }: { result: Result; emptyMessage?: string }) {
  const { t } = useTranslation();
  if (result.kind === 'empty')
    return (
      <StatusBanner tone="warning" live>
        {emptyMessage ?? t('export.empty')}
      </StatusBanner>
    );
  if (result.kind === 'error')
    return (
      <StatusBanner tone="error" live>
        {t('common.error')}
      </StatusBanner>
    );
  return (
    <StatusBanner tone="success" live>
      {t('export.done', { file: result.file })}
    </StatusBanner>
  );
}

export default function Export() {
  const { t, i18n } = useTranslation();
  const { appUser } = useAuth();
  const { sites, siteId, setSiteId, canSwitch } = useSiteScope();
  const role = appUser?.role;
  const isAdmin = role === 'admin';
  const isCarasso = role === 'carasso';
  const [from, setFrom] = useState(todayIso());
  const [to, setTo] = useState(todayIso());
  const [busy, setBusy] = useState<ReportKind | null>(null);
  /** Distinguishable outcomes instead of one silent button, so nobody taps again for three copies. */
  const [result, setResult] = useState<Result | null>(null);

  /* The file's language, Hebrew until this person picks otherwise; remembered per user. */
  const [lang, chooseLang] = useExportLang();

  /* Grouped or separate rows, shared with the jobs grid. Admin only: a
     manager's or Carasso's file is always one row per job. */
  const [storedRowMode, setRowMode] = useServiceRowMode();
  const rowMode: ServiceRowMode = isAdmin ? storedRowMode : 'grouped';

  /* The one saved layout, plus this download's own toggles on top of it (never saved by a non-admin). */
  const [columns, setColumns] = useState<ColumnConfig[] | null>(null);
  const [hideNames, setHideNames] = useState(true);
  const [hidePrices, setHidePrices] = useState(true);
  const [settingsFailed, setSettingsFailed] = useState(false);
  const [savingLayout, setSavingLayout] = useState(false);
  const [layoutResult, setLayoutResult] = useState<'saved' | 'error' | null>(null);

  useEffect(() => {
    let live = true;
    void fetchAppSettings().then((s) => {
      if (!live) return;
      setSettingsFailed(!s.ok);
      setHideNames(s.hideWorkerNames);
      setHidePrices(s.hideClientPrices);
      setColumns(s.customerReportColumns);
    });
    return () => {
      live = false;
    };
  }, []);

  /** Admin or Carasso with no site picked = every site they may see: one file, with a Site column. */
  const multiSite = canSwitch && siteId === null && sites.length > 1;
  const shown = columns ? availableColumns(columns, { role, hideWorkerNames: hideNames, hideClientPrices: hidePrices, multiSite }) : [];
  const visibleCount = shown.filter((c) => c.visible).length;
  /** Managers are pinned to a site (set by the scope hook); the others read every site they may. */
  const scopeReady = canSwitch ? sites.length > 0 : Boolean(siteId);

  /* Worker pay is admin-only on the Services screen, so this sheet is too. */
  const canSeePay = isAdmin;

  /* Who the payment sheet is for. Empty until picked — the report is per
     worker, so there is no sensible default and guessing one would produce a
     file for the wrong person under a plausible name. */
  const [workers, setWorkers] = useState<Pick<AppUser, 'id' | 'name'>[]>([]);
  const [workerId, setWorkerId] = useState('');

  /* Everyone on staff, every site: the payment sheet is per person across sites
     (0019). Inactive staff are included; they are still owed for earlier jobs. */
  // list_staff() is closed to Carasso, so it is not even asked for.
  const staff = useStaff(!isCarasso);
  useEffect(() => {
    if (!canSeePay) return;
    let cancelled = false;
    void supabase
      .from('users')
      .select('id,name')
      .order('name')
      .then(({ data }) => {
        if (cancelled) return;
        setWorkers(data ?? []);
      });
    return () => {
      cancelled = true;
    };
  }, [canSeePay]);

  const selectedWorker = workers.find((w) => w.id === workerId);

  /* The customer report's service filter: none picked = every service. Same
     option lists as the jobs grid (Carasso's never touches `services`, which carries pay). */
  const [serviceIds, setServiceIds] = useState<string[]>([]);
  const [services, setServices] = useState<Pick<Service, 'id' | 'name_en' | 'name_ru' | 'name_he'>[] | null>(null);
  const [servicesFailed, setServicesFailed] = useState(false);
  const userId = appUser?.id;
  useEffect(() => {
    if (!userId) return;
    let live = true;
    void (isCarasso ? cached(userId, 'jobs:services:carasso', fetchCarassoServices) : cached(userId, 'jobs:services', fetchFilterServices)).then(
      (list) => {
        if (!live) return;
        setServicesFailed(!list);
        setServices(list ?? []);
      },
    );
    return () => {
      live = false;
    };
  }, [userId, isCarasso]);
  const chosenServices = (services ?? []).filter((s) => serviceIds.includes(s.id));

  /** Both bounds are inclusive local calendar days, as in the jobs grid. */
  function bounds() {
    return {
      fromIso: new Date(`${from}T00:00:00`).toISOString(),
      toIso: new Date(`${to}T23:59:59.999`).toISOString(),
    };
  }

  /**
   * The customer report's jobs. Admin and Carasso read `jobs_carasso` (client
   * prices; for Carasso the database also blanks names while they are hidden).
   * A manager reads `jobs_manager` with none of the money fields selected.
   * Fetched in chunks so a multi-site month is never silently cut at 1,000.
   */
  async function fetchCustomerJobs(mode: ServiceRowMode): Promise<ExportJob[] | null> {
    const { fromIso, toIso } = bounds();
    const all: ExportJob[] = [];
    for (let start = 0; ; start += CHUNK) {
      const base = isAdmin || isCarasso
        ? supabase.from(CARASSO_JOBS_VIEW).select(CARASSO_JOB_COLUMNS)
        : supabase.from('jobs_manager').select(MANAGER_REPORT_FIELDS).is('deleted_at', null);
      let query = base
        .gte('created_at', fromIso)
        .lte('created_at', toIso)
        .order('created_at', { ascending: true })
        .order('id', { ascending: true })
        .range(start, start + CHUNK - 1);
      // Any-match on `service_ids`; skipped when nothing is picked.
      query = applyJobFilters(query, { siteId, serviceIds });
      const { data, error } = await query;
      if (error) return null;
      const page = (data ?? []) as unknown as (CarassoJob | FetchedJob)[];
      if (isAdmin || isCarasso)
        all.push(
          ...customerRows(
            (page as CarassoJob[]).map((j) => narrowCarassoJob(j, serviceIds)).filter((j): j is CarassoJob => j !== null),
            mode,
          ),
        );
      else
        all.push(
          ...(page as FetchedJob[])
            // Only the picked services' names; a job with none of them left is not in the file.
            .filter((j) => !serviceIds.length || onlyLines(j.services, serviceIds).length > 0)
            .map((j) => ({
              created_at: j.created_at,
              plate: j.plate,
              vin: j.vin,
              brand: j.brand,
              billing_code: j.billing_code,
              worker_note: j.worker_note,
              site: j.site,
              worker_price: 0,
              // Names only: the view's lines carry pay, which never goes in this file.
              service: exportService(onlyLines(j.services, serviceIds)),
              // Everyone who worked the car, submitter first: "Dana, Avi".
              worker: {
                name: [submitterName(j, j.worker?.name ?? ''), ...staffNames(staff, j.coworker_ids)].filter(Boolean).join(', '),
              },
            })),
        );
      if (page.length < CHUNK) return all;
    }
  }

  /**
   * The payment sheet's jobs: narrowed in Postgres to this person's (submitted
   * or co-worked, any site), so the file can never hold somebody else's job.
   */
  async function fetchPaymentJobs(forWorkerId: string): Promise<FetchedJob[] | null> {
    const { fromIso, toIso } = bounds();
    const { data, error } = await supabase
      .from('jobs_manager')
      .select(PAYMENT_FIELDS)
      .is('deleted_at', null)
      .gte('created_at', fromIso)
      .lte('created_at', toIso)
      .order('created_at', { ascending: true })
      .or(paymentJobsFilter(forWorkerId));
    if (error) return null;
    return (data ?? []) as unknown as FetchedJob[];
  }

  async function runExport(kind: ReportKind) {
    if ((kind === 'customer' && (!scopeReady || !columns)) || !periodComplete) return;
    // The payment sheet is per worker; without one there is no report to build.
    if (kind === 'payments' && !selectedWorker) return;
    setBusy(kind);
    setResult(null);

    try {
      const locale = exportLocale(lang);
      let rows;
      let sheetName;
      let file;
      if (kind === 'customer') {
        const jobs = await fetchCustomerJobs(rowMode);
        if (!jobs) return setResult({ kind: 'error', for: kind });
        if (jobs.length === 0) return setResult({ kind: 'empty', for: kind });
        rows = buildCustomerReport(jobs, shown, locale, lang);
        sheetName = REPORT_SHEET_NAME;
        file = customerReportFileName(from, to);
      } else {
        const jobs = await fetchPaymentJobs(workerId);
        if (!jobs) return setResult({ kind: 'error', for: kind });
        if (jobs.length === 0) return setResult({ kind: 'empty', for: kind });
        // This person's share, and their own name on every row — the job's
        // submitter may be somebody else.
        // Each line at this person's share of that line (Postgres allocated it,
        // 0033); the job share is only the fallback for a job with no lines.
        rows = buildWorkerPaymentReport(
          paymentJobs(jobs, workerId, selectedWorker!.name),
          selectedWorker!.name,
          locale,
          lang,
          rowMode,
        );
        sheetName = SHEET_NAMES[lang].payments;
        // The worker's name goes in the filename: these land in a Downloads folder a month at a time.
        file = `payments-${selectedWorker!.name}-${from}-to-${to}.xlsx`;
      }
      await downloadWorkbook(rows, sheetName, file, lang);
      setResult({ kind: 'done', file, for: kind });
    } catch {
      setResult({ kind: 'error', for: kind });
    } finally {
      setBusy(null);
    }
  }

  /** Admin: saves this view's columns as THE layout (every other column keeps its place). */
  async function saveLayout() {
    if (!columns) return;
    setSavingLayout(true);
    setLayoutResult(null);
    const { error } = await saveCustomerReportLayout(columns);
    setSavingLayout(false);
    setLayoutResult(error ? 'error' : 'saved');
  }

  /* A cleared date input makes `new Date('T00:00:00')` invalid and
     `.toISOString()` throw, so every export is gated on both ends. */
  const periodComplete = Boolean(from && to);

  /** The period as a person reads it, in their own locale. */
  const period = periodComplete
    ? {
        from: formatDate(new Date(`${from}T00:00:00`), i18n.language, LONG_DATE),
        to: formatDate(new Date(`${to}T00:00:00`), i18n.language, LONG_DATE),
      }
    : null;

  const siteChoices = canSwitch && sites.length > (isCarasso ? 1 : 0);

  return (
    <Page width="form">
      <PageHeading>{t('export.title')}</PageHeading>

      {/* The period comes first and on its own card, because it (and the file
          language) is shared by every report below. */}
      <Card className="space-y-4">
        <SectionHeading icon="calendar">{t('export.periodTitle')}</SectionHeading>
        <p className="text-sm text-ink-600">{canSeePay ? t('export.periodHelp') : t('export.periodHelpOne')}</p>

        {siteChoices && (
          <Field htmlFor="export-site" label={t('export.site')}>
            <Select
              id="export-site"
              value={siteId ?? ''}
              onChange={(e) => {
                setSiteId(e.target.value || null);
                setResult(null);
              }}
            >
              <option value="">{isCarasso ? t('export.allMySites') : t('jobs.allSites')}</option>
              {sites.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </Select>
          </Field>
        )}

        {/* Stacked on a phone, paired from `sm` up — a date input is unusable
            at half of a 360px row. */}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field htmlFor="export-from" label={t('export.from')}>
            <DateInput
              id="export-from"
             
              value={from}
              onChange={(e) => {
                setFrom(e.target.value);
                setResult(null);
              }}
            />
          </Field>
          <Field htmlFor="export-to" label={t('export.to')}>
            <DateInput
              id="export-to"
             
              value={to}
              onChange={(e) => {
                setTo(e.target.value);
                setResult(null);
              }}
            />
          </Field>
        </div>

        <Field htmlFor="export-lang" label={t('export.language')} hint={<span className="text-ink-500">{t('export.languageHint')}</span>}>
          <Select id="export-lang" value={lang} onChange={(e) => chooseLang(e.target.value as ExportLang)}>
            <option value="he">עברית</option>
            <option value="en">English</option>
          </Select>
        </Field>

        {/* Shared by both reports, like the language. Admin only. */}
        {isAdmin && (
          <Field
            htmlFor="export-service-rows"
            label={t('export.serviceRows')}
            hint={<span className="text-ink-500">{t('export.serviceRowsHelp')}</span>}
          >
            <Select
              id="export-service-rows"
              value={rowMode}
              onChange={(e) => {
                setRowMode(e.target.value as ServiceRowMode);
                setResult(null);
              }}
            >
              <option value="grouped">{t('jobs.grouped')}</option>
              <option value="separate">{t('jobs.separate')}</option>
            </Select>
          </Field>
        )}

        {!periodComplete && <StatusBanner tone="warning">{t('export.periodIncomplete')}</StatusBanner>}
      </Card>

      <Card className="space-y-3">
        <SectionHeading icon="clipboard">{t('export.customerTitle')}</SectionHeading>

        {settingsFailed && <StatusBanner tone="error">{t('common.error')}</StatusBanner>}

        {period && (
          <PeriodLine>
            {chosenServices.length
              ? t('export.periodCoversServices', {
                  ...period,
                  services: chosenServices.map((s) => serviceName(s, i18n.language)).join(', '),
                })
              : t('export.periodCovers', period)}
          </PeriodLine>
        )}

        {/* Which services go in this file. Hidden only when there is nothing to pick. */}
        {servicesFailed ? (
          <StatusBanner tone="warning">{t('export.servicesFailed')}</StatusBanner>
        ) : (
          services &&
          services.length > 0 && (
            <details className="rounded-xl border border-line bg-surface">
              <summary className="flex min-h-control cursor-pointer items-center justify-between gap-3 px-4 text-sm font-semibold text-ink-900">
                <span>{t('export.services')}</span>
                <span className="font-medium text-ink-600">
                  {chosenServices.length ? t('export.servicesCount', { count: chosenServices.length }) : t('export.servicesAll')}
                </span>
              </summary>
              <div className="space-y-3 border-t border-line p-4">
                <p className="text-sm text-ink-600">{t('export.servicesHint')}</p>
                <ServiceChips
                  label={t('export.services')}
                  services={services}
                  selected={serviceIds}
                  onToggle={(id) => {
                    // A run in flight keeps the filter it started with; its result must not be relabelled.
                    if (busy) return;
                    setServiceIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
                    setResult((r) => (r?.for === 'customer' ? null : r));
                  }}
                />
              </div>
            </details>
          )
        )}

        {/* This download's columns. Everyone may toggle them for this file; only
            an admin can keep them as the layout (and reorder). */}
        {columns && (
          <details className="rounded-xl border border-line bg-surface">
            <summary className="flex min-h-control cursor-pointer items-center justify-between gap-3 px-4 text-sm font-semibold text-ink-900">
              <span>{t('export.columnsTitle')}</span>
              <span className="font-medium text-ink-600">{t('export.configSummary', { count: visibleCount })}</span>
            </summary>
            <div className="space-y-3 border-t border-line p-4">
              <p className="text-sm text-ink-600">{isAdmin ? t('export.columnsHelpAdmin') : t('export.columnsHelp')}</p>
              <ReportColumns
                reorder={isAdmin}
                columns={shown}
                onChange={(next) => {
                  setLayoutResult(null);
                  setColumns((prev) => mergeColumnSubset(prev!, next));
                }}
              />
              {isAdmin && (
                <>
                  {layoutResult === 'saved' && (
                    <StatusBanner tone="success" live>
                      {t('export.configSaved')}
                    </StatusBanner>
                  )}
                  {layoutResult === 'error' && (
                    <StatusBanner tone="error" live>
                      {t('common.error')}
                    </StatusBanner>
                  )}
                  <div className="flex flex-wrap items-center gap-3">
                    <Button variant="secondary" icon="check" busy={savingLayout} onClick={() => void saveLayout()}>
                      {t('export.saveLayout')}
                    </Button>
                    <Link to="/admin/settings" className="inline-flex min-h-tap items-center text-sm font-semibold underline underline-offset-2">
                      {t('export.layoutInSettings')}
                    </Link>
                  </div>
                </>
              )}
            </div>
          </details>
        )}

        {result?.for === 'customer' && (
          <ResultBanner result={result} emptyMessage={serviceIds.length ? t('export.emptyServices') : undefined} />
        )}

        <Button
          size="lg"
          block
          icon="download"
          busy={busy === 'customer'}
          disabled={!scopeReady || !columns || visibleCount === 0 || !periodComplete || busy !== null}
          onClick={() => void runExport('customer')}
        >
          {busy === 'customer' ? t('export.preparing') : t('export.downloadCustomer')}
        </Button>

        {/* Stated on the button's own card, not in a help page: this is the
            file that leaves the building. */}
        <p className="flex items-start gap-1.5 text-xs text-ink-600">
          <Icon name="info" size={14} className="mt-0.5 shrink-0" />
          <span>{t('export.customerHelp')}</span>
        </p>

        {visibleCount === 0 && columns && (
          <StatusBanner tone="warning">{t('export.noColumns')}</StatusBanner>
        )}
      </Card>

      {canSeePay && (
        <Card className="space-y-3">
          <SectionHeading icon="users">{t('export.paymentsTitle')}</SectionHeading>
          <p className="text-sm text-ink-600">{t('export.paymentsHelp')}</p>

          <Field htmlFor="export-worker" label={t('export.worker')}>
            <WorkerPicker
              id="export-worker"
              workers={workers}
              value={workerId}
              onChange={(id) => {
                setWorkerId(id);
                setResult(null);
              }}
            />
          </Field>

          {/* What this button is about to produce, named in full: whose jobs, and over which dates. */}
          {period && (
            <PeriodLine>
              {selectedWorker
                ? t('export.periodCoversWorker', { ...period, worker: selectedWorker.name })
                : t('export.periodCovers', period)}
            </PeriodLine>
          )}

          {result?.for === 'payments' && (
            <ResultBanner
              result={result}
              /* "No jobs in that date range" is ambiguous here — it reads as if
                 the yard was shut. Name the worker. */
              emptyMessage={
                selectedWorker ? t('export.emptyWorker', { worker: selectedWorker.name }) : undefined
              }
            />
          )}

          <Button
            block
            icon="download"
            variant="secondary"
            busy={busy === 'payments'}
            disabled={!workerId || !periodComplete || busy !== null}
            onClick={() => void runExport('payments')}
          >
            {busy === 'payments' ? t('export.preparing') : t('export.downloadPayments')}
          </Button>
        </Card>
      )}
    </Page>
  );
}
