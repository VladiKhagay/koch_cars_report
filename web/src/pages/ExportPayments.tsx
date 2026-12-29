import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { supabase } from '../lib/supabase';
import { SHEET_NAMES, buildWorkerPaymentReport, exportLocale } from '../lib/exports';
import { rangeFor, type Range } from '../lib/dateRange';
import { EXPORT_LANG_NAME, periodBounds, periodProblem } from '../lib/exportReport';
import { useServiceRowMode } from '../lib/serviceRows';
import { downloadWorkbook } from '../lib/excelFile';
import type { AppUser } from '../lib/types';
import { paymentJobs, paymentJobsFilter, type PaymentFetchedJob } from './exportColumns';
import { useExportLang } from '../components/useExportLang';
import {
  ExportLayout,
  FileLanguageField,
  PeriodField,
  PeriodText,
  ServiceRowsField,
  type ExportResult,
} from '../components/ExportReport';
import WorkerPicker from '../components/WorkerPicker';
import { Field } from '../components/ui';

/** The payment sheet's fields. Admin only, read from jobs_manager, which carries the pay. */
const PAYMENT_FIELDS =
  'created_at, plate, vin, brand, billing_code, worker_price,' +
  ' worker_id, coworker_ids, submitter_share, coworker_share,' +
  ' worker:users!jobs_worker_id_fkey(name), site:sites(name), services';

/** One worker's pay sheet, always across every site they worked at. Rendered for admins only. */
export default function ExportPayments() {
  const { t } = useTranslation();
  const [period, setPeriod] = useState<Range>(() => rangeFor('thisMonth'));
  const [lang, chooseLang] = useExportLang('payments');
  const [rowMode, setRowMode] = useServiceRowMode('payments');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ExportResult | null>(null);

  /* Who the payment sheet is for. Empty until picked — the report is per
     worker, so there is no sensible default and guessing one would produce a
     file for the wrong person under a plausible name. */
  const [workers, setWorkers] = useState<Pick<AppUser, 'id' | 'name'>[]>([]);
  const [workersFailed, setWorkersFailed] = useState(false);
  const [workerId, setWorkerId] = useState('');

  /* Everyone on staff, every site: the payment sheet is per person across sites
     (0019). Inactive staff are included; they are still owed for earlier jobs. */
  useEffect(() => {
    let cancelled = false;
    void supabase
      .from('users')
      .select('id,name')
      .order('name')
      .then(({ data, error }) => {
        if (cancelled) return;
        setWorkersFailed(Boolean(error));
        setWorkers(data ?? []);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const selectedWorker = workers.find((w) => w.id === workerId);

  /**
   * The payment sheet's jobs: narrowed in Postgres to this person's (submitted
   * or co-worked, any site), so the file can never hold somebody else's job.
   */
  async function fetchPaymentJobs(forWorkerId: string): Promise<PaymentFetchedJob[] | null> {
    const { fromIso, toIso } = periodBounds(period);
    const { data, error } = await supabase
      .from('jobs_manager')
      .select(PAYMENT_FIELDS)
      .is('deleted_at', null)
      .gte('created_at', fromIso)
      .lte('created_at', toIso)
      .order('created_at', { ascending: true })
      .or(paymentJobsFilter(forWorkerId));
    if (error) return null;
    return (data ?? []) as unknown as PaymentFetchedJob[];
  }

  async function download() {
    // The payment sheet is per worker; without one there is no report to build.
    if (!selectedWorker || periodProblem(period)) return;
    setBusy(true);
    setResult(null);
    try {
      const { name } = selectedWorker;
      const jobs = await fetchPaymentJobs(workerId);
      if (!jobs) return setResult({ kind: 'error' });
      if (jobs.length === 0) return setResult({ kind: 'empty', message: t('export.emptyWorker', { worker: name }) });
      // This person's share and their own name on every row: the job's submitter may be somebody else.
      const rows = buildWorkerPaymentReport(paymentJobs(jobs, workerId, name), name, exportLocale(lang), lang, rowMode);
      // The worker's name goes in the filename: these land in a Downloads folder a month at a time.
      const file = `payments-${name}-${period.from}-to-${period.to}.xlsx`;
      await downloadWorkbook(rows, SHEET_NAMES[lang].payments, file, lang);
      setResult({ kind: 'done', file });
    } catch {
      setResult({ kind: 'error' });
    } finally {
      setBusy(false);
    }
  }

  /** Wraps a setter: any changed setting makes the last download's message stale. */
  const change =
    <T,>(set: (value: T) => void) =>
    (value: T) => {
      set(value);
      setResult(null);
    };

  return (
    <ExportLayout
      settings={
        // The picker has its own column: its list closes on a pick, and nothing below it should jump.
        <div className="grid gap-x-6 gap-y-5 @lg:grid-cols-2">
          {/* Side by side, the list fills the height the other settings set; `contain` keeps a long list from stretching the row. */}
          <div className="min-w-0 @lg:[contain:size] @lg:*:flex @lg:*:h-full @lg:*:flex-col">
            <Field htmlFor="export-worker" label={t('export.worker')}>
              <WorkerPicker fill id="export-worker" workers={workers} value={workerId} onChange={change(setWorkerId)} />
            </Field>
          </div>
          <div className="grid min-w-0 grid-cols-1 content-start gap-5">
            <PeriodField wide value={period} onChange={change(setPeriod)} />
            <FileLanguageField value={lang} onChange={change(chooseLang)} />
            <ServiceRowsField value={rowMode} onChange={change(setRowMode)} />
          </div>
        </div>
      }
      summary={[
        { label: t('export.worker'), value: selectedWorker?.name ?? t('export.workerMissing') },
        { label: t('export.dates'), value: <PeriodText value={period} /> },
        { label: t('export.site'), value: t('jobs.allSites') },
        { label: t('export.language'), value: EXPORT_LANG_NAME[lang] },
      ]}
      notice={workersFailed ? t('export.workersFailed') : undefined}
      downloadLabel={t('export.downloadPayments')}
      canDownload={Boolean(selectedWorker) && !periodProblem(period)}
      busy={busy}
      onDownload={() => void download()}
      result={result}
      note={t('export.paymentsHelp')}
    />
  );
}
