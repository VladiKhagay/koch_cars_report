import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../context/AuthContext';
import { supabase } from '../lib/supabase';
import { useSiteScope } from '../lib/useSiteScope';
import {
  REPORT_SHEET_NAME,
  buildCustomerReport,
  customerReportFileName,
  exportLocale,
  exportService,
  type ExportJob,
} from '../lib/exports';
import { rangeFor, type Range } from '../lib/dateRange';
import { EXPORT_LANG_NAME, periodBounds, periodProblem } from '../lib/exportReport';
import { useServiceRowMode, type ServiceRowMode } from '../lib/serviceRows';
import { downloadWorkbook } from '../lib/excelFile';
import {
  CARASSO_JOBS_VIEW,
  CARASSO_JOB_COLUMNS,
  fetchAppSettings,
  fetchCarassoServices,
  saveCustomerReportLayout,
} from '../lib/carasso';
import { availableColumns, type ColumnConfig } from '../lib/reportConfig';
import { staffNames, useStaff } from '../lib/useStaff';
import type { CarassoJob, Service } from '../lib/types';
import { applyJobFilters, fetchFilterServices, submitterName } from '../lib/jobs';
import { cached } from '../lib/lookupCache';
import { serviceName } from '../lib/serviceName';
import { customerFileWarnings, customerRows, mergeColumnSubset, narrowCarassoJob, onlyLines, type PaymentFetchedJob } from './exportColumns';
import { useExportLang } from '../components/useExportLang';
import {
  ExportLayout,
  FileLanguageField,
  PeriodField,
  PeriodText,
  ServiceRowsField,
  SettingsDisclosure,
  type ExportResult,
} from '../components/ExportReport';
import ReportColumns from '../components/ReportColumns';
import ServiceChips from '../components/ServiceChips';
import StatusBanner from '../components/StatusBanner';
import { Button, Field, Select } from '../components/ui';

/** Rows per request: PostgREST caps a response (1,000 by default) and a multi-site month is bigger. */
const CHUNK = 1000;

/** A manager's customer report: no pay and (not being readable to them) no client prices. */
const MANAGER_REPORT_FIELDS =
  'created_at, plate, vin, brand, billing_code, worker_note, worker_id, coworker_ids, worker_label,' +
  ' worker:users!jobs_worker_id_fkey(name), site:sites(name), services';

/** The report that goes to the customer: every exporting role, over the sites they may see. */
export default function ExportCustomer() {
  const { t, i18n } = useTranslation();
  const { appUser } = useAuth();
  const { sites, siteId, setSiteId, canSwitch, sitesLoaded } = useSiteScope();
  const role = appUser?.role;
  const isAdmin = role === 'admin';
  const isCarasso = role === 'carasso';
  const [period, setPeriod] = useState<Range>(() => rangeFor('thisMonth'));
  const [busy, setBusy] = useState(false);
  /** Distinguishable outcomes instead of one silent button, so nobody taps again for three copies. */
  const [result, setResult] = useState<ExportResult | null>(null);
  const [lang, chooseLang] = useExportLang('customer');

  /* Admin only: a manager's or Carasso's file is always one row per job. */
  const [storedRowMode, setRowMode] = useServiceRowMode('customer');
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

  // list_staff() is closed to Carasso, so it is not even asked for.
  const staff = useStaff(!isCarasso);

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

  /**
   * The customer report's jobs. Admin and Carasso read `jobs_carasso` (client
   * prices; for Carasso the database also blanks names while they are hidden).
   * A manager reads `jobs_manager` with none of the money fields selected.
   * Fetched in chunks so a multi-site month is never silently cut at 1,000.
   */
  async function fetchCustomerJobs(mode: ServiceRowMode): Promise<ExportJob[] | null> {
    const { fromIso, toIso } = periodBounds(period);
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
      const page = (data ?? []) as unknown as (CarassoJob | PaymentFetchedJob)[];
      if (isAdmin || isCarasso)
        all.push(
          ...customerRows(
            (page as CarassoJob[]).map((j) => narrowCarassoJob(j, serviceIds)).filter((j): j is CarassoJob => j !== null),
            mode,
          ),
        );
      else
        all.push(
          ...(page as PaymentFetchedJob[])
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

  async function download() {
    if (!scopeReady || !columns || periodProblem(period)) return;
    setBusy(true);
    setResult(null);
    try {
      const jobs = await fetchCustomerJobs(rowMode);
      if (!jobs) return setResult({ kind: 'error' });
      if (jobs.length === 0)
        return setResult({ kind: 'empty', message: t(serviceIds.length ? 'export.emptyServices' : 'export.empty') });
      const file = customerReportFileName(period.from, period.to);
      await downloadWorkbook(buildCustomerReport(jobs, shown, exportLocale(lang), lang), REPORT_SHEET_NAME, file, lang);
      setResult({ kind: 'done', file });
    } catch {
      setResult({ kind: 'error' });
    } finally {
      setBusy(false);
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

  /** Wraps a setter: any changed setting makes the last download's message stale. */
  const change =
    <T,>(set: (value: T) => void) =>
    (value: T) => {
      set(value);
      setResult(null);
    };

  // Kept in place while the sites load, so the fields under it don't jump.
  const siteChoices = canSwitch && (!sitesLoaded || sites.length > (isCarasso ? 1 : 0));
  const sitesFailed = canSwitch && sitesLoaded && sites.length === 0;
  const allSites = isCarasso ? t('export.allMySites') : t('jobs.allSites');
  const siteName = siteId === null ? (canSwitch ? allSites : undefined) : sites.find((s) => s.id === siteId)?.name;
  const servicesText = !services
    ? undefined
    : chosenServices.length
      ? chosenServices.map((s) => serviceName(s, i18n.language)).join(', ')
      : t('export.servicesAll');
  const columnsText = columns ? t('export.columnsOn', { visible: visibleCount, total: shown.length }) : undefined;

  return (
    <ExportLayout
      settings={
        <div className="space-y-6">
          <div className="grid gap-x-6 gap-y-5 @lg:grid-cols-2">
            {siteChoices && (
              <Field htmlFor="export-site" label={t('export.site')}>
                <Select
                  id="export-site"
                  value={siteId ?? ''}
                  disabled={!sitesLoaded}
                  onChange={(e) => change(setSiteId)(e.target.value || null)}
                >
                  <option value="">{sitesLoaded ? allSites : ''}</option>
                  {sites.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </Select>
              </Field>
            )}
            <PeriodField wide={!siteChoices} value={period} onChange={change(setPeriod)} />
            <FileLanguageField value={lang} onChange={change(chooseLang)} />
            {isAdmin && <ServiceRowsField value={rowMode} onChange={change(setRowMode)} />}
          </div>

          {servicesFailed && <StatusBanner tone="warning">{t('export.servicesFailed')}</StatusBanner>}
          {settingsFailed && <StatusBanner tone="error">{t('export.columnsFailed')}</StatusBanner>}

          <div>
            {!servicesFailed && (!services || services.length > 0) && (
              <SettingsDisclosure
                title={t('export.services')}
                value={
                  services
                    ? chosenServices.length
                      ? t('export.servicesCount', { count: chosenServices.length })
                      : t('export.servicesAll')
                    : undefined
                }
              >
                <p className="text-sm text-ink-600">{t('export.servicesHint')}</p>
                <ServiceChips
                  label={t('export.services')}
                  services={services ?? []}
                  selected={serviceIds}
                  onToggle={(id) =>
                    change(setServiceIds)(serviceIds.includes(id) ? serviceIds.filter((x) => x !== id) : [...serviceIds, id])
                  }
                />
              </SettingsDisclosure>
            )}

            {/* Everyone may toggle columns for this file; only an admin can reorder them or keep them for everyone. */}
            <SettingsDisclosure title={t('export.columnsTitle')} value={columnsText}>
              <p className="text-sm text-ink-600">{isAdmin ? t('export.columnsHelpAdmin') : t('export.columnsHelp')}</p>
              <ReportColumns
                reorder={isAdmin}
                columns={shown}
                onChange={(next) => {
                  setLayoutResult(null);
                  setResult(null);
                  setColumns((prev) => mergeColumnSubset(prev!, next));
                }}
              />
              {/* Not after a failed load: that would save the all-off fallback over everyone's layout. */}
              {isAdmin && !settingsFailed && (
                <>
                  {layoutResult && (
                    <StatusBanner tone={layoutResult === 'saved' ? 'success' : 'error'} live>
                      {t(layoutResult === 'saved' ? 'export.configSaved' : 'export.layoutFailed')}
                    </StatusBanner>
                  )}
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                    <Button variant="secondary" busy={savingLayout} disabled={!columns} onClick={() => void saveLayout()}>
                      {t('export.saveLayout')}
                    </Button>
                    <Link to="/admin/settings" className="inline-flex min-h-tap items-center text-sm font-semibold underline underline-offset-2">
                      {t('export.layoutInSettings')}
                    </Link>
                  </div>
                </>
              )}
            </SettingsDisclosure>
          </div>
        </div>
      }
      summary={[
        { label: t('export.dates'), value: <PeriodText value={period} /> },
        ...(sitesFailed || (sitesLoaded && !siteName) ? [] : [{ label: t('export.site'), value: sitesLoaded ? siteName : undefined }]),
        ...(servicesFailed ? [] : [{ label: t('export.services'), value: servicesText }]),
        { label: t('export.columnsTitle'), value: columnsText },
        { label: t('export.language'), value: EXPORT_LANG_NAME[lang] },
      ]}
      notice={sitesFailed ? t('export.sitesFailed') : columns && visibleCount === 0 ? t('export.noColumns') : undefined}
      downloadLabel={t('export.downloadCustomer')}
      canDownload={scopeReady && columns !== null && visibleCount > 0 && !periodProblem(period)}
      busy={busy}
      onDownload={() => void download()}
      result={result}
      note={[t('export.customerHelp'), ...customerFileWarnings(shown).map((w) => t(`export.warn.${w}`))].join(' ')}
    />
  );
}
