import { useId, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { rangeFor, presetFor, type Range } from '../lib/dateRange';
import { EXPORT_LANG_NAME, periodProblem } from '../lib/exportReport';
import { formatDate, LONG_DATE } from '../lib/formatDate';
import type { ExportLang } from '../lib/reportConfig';
import type { ServiceRowMode } from '../lib/serviceRows';
import Icon from './Icon';
import StatusBanner from './StatusBanner';
import { Button, Card, DataList, DateInput, Field, SectionHeading, Select, Skeleton } from './ui';

/**
 * What the two export reports share: the page shape (settings beside a summary
 * with the download button) and the fields both offer. Each report renders its
 * own copy with its own state, so a change in one never reaches the other.
 */

export type ExportResult = { kind: 'empty'; message: string } | { kind: 'done'; file: string } | { kind: 'error' };

export function ExportLayout({
  settings,
  summary,
  notice,
  downloadLabel,
  canDownload,
  busy,
  onDownload,
  result,
  note,
}: {
  settings: ReactNode;
  /** The file about to be made, read back. `undefined` is still loading. */
  summary: { label: string; value: ReactNode | undefined }[];
  /** Why the download is off, when the settings alone don't show it. */
  notice?: ReactNode;
  downloadLabel: string;
  canDownload: boolean;
  busy: boolean;
  onDownload: () => void;
  result: ExportResult | null;
  /** Who may receive this file. */
  note: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
      <Card className="md:p-6">
        <SectionHeading>{t('export.settings')}</SectionHeading>
        {/* Locked while a file is being made, so its result never sits beside settings it didn't use. */}
        <fieldset disabled={busy} className="min-w-0 disabled:opacity-60">
          {/* The fields pair up by this card's width, not the screen's: at 1024px the summary takes the room. */}
          <div className="@container">{settings}</div>
        </fieldset>
      </Card>

      <Card className="space-y-4 md:p-6 lg:sticky lg:top-8">
        <div>
          <SectionHeading>{t('export.thisFile')}</SectionHeading>
          <DataList
            items={summary.map((s) => ({ label: s.label, value: s.value ?? <Skeleton className="h-4 w-24" /> }))}
          />
        </div>
        {notice && <StatusBanner tone="warning">{notice}</StatusBanner>}
        <Button size="lg" block icon="download" busy={busy} disabled={!canDownload} onClick={onDownload}>
          {busy ? t('export.preparing') : downloadLabel}
        </Button>
        {result && (
          <StatusBanner
            tone={result.kind === 'done' ? 'success' : result.kind === 'empty' ? 'warning' : 'error'}
            live
          >
            <span className="break-words">
              {result.kind === 'done'
                ? t('export.done', { file: result.file })
                : result.kind === 'empty'
                  ? result.message
                  : t('export.failed')}
            </span>
          </StatusBanner>
        )}
        <p className="text-sm text-ink-600">{note}</p>
      </Card>
    </div>
  );
}

const QUICK = ['thisMonth', 'lastMonth'] as const;

/** Three cells (quick picks, from, to) laid out by the parent's grid. */
export function PeriodField({
  value,
  onChange,
  wide,
}: {
  value: Range;
  onChange: (next: Range) => void;
  /** The quick picks take a whole row, when no other field shares it. */
  wide?: boolean;
}) {
  const { t } = useTranslation();
  const id = useId();
  const preset = presetFor(value);
  const problem = periodProblem(value);
  const invalid = problem ? { 'aria-invalid': true, 'aria-describedby': `${id}-problem` } : {};
  return (
    <div role="group" aria-labelledby={`${id}-label`} className="contents">
      <div className={wide ? 'col-span-full' : ''}>
        <p id={`${id}-label`} className="mb-2 text-sm font-medium text-ink-700">
          {t('export.dates')}
        </p>
        <div className="flex gap-1 rounded-xl border border-line bg-sunken p-1">
          {QUICK.map((q) => (
            <button
              key={q}
              type="button"
              aria-pressed={preset === q}
              onClick={() => onChange(rangeFor(q))}
              className={`inline-flex min-h-tap flex-1 items-center justify-center rounded-lg px-1.5 text-sm font-semibold transition-colors duration-150 ${
                preset === q ? 'bg-surface text-ink-900 shadow-card' : 'text-ink-600 hover:text-ink-900'
              }`}
            >
              {t(`myJobs.preset.${q}`)}
            </button>
          ))}
        </div>
      </div>
      <Field htmlFor={`${id}-from`} label={t('export.from')}>
        <DateInput id={`${id}-from`} value={value.from} onChange={(e) => onChange({ ...value, from: e.target.value })} {...invalid} />
      </Field>
      <Field htmlFor={`${id}-to`} label={t('export.to')}>
        <DateInput id={`${id}-to`} value={value.to} onChange={(e) => onChange({ ...value, to: e.target.value })} {...invalid} />
      </Field>
      {problem && (
        <p id={`${id}-problem`} role="alert" className="col-span-full -mt-3 flex items-start gap-1.5 text-sm font-medium text-danger-700">
          <Icon name="alertCircle" size={16} className="mt-0.5 shrink-0" />
          <span>{t(problem === 'incomplete' ? 'export.periodIncomplete' : 'export.periodReversed')}</span>
        </p>
      )}
    </div>
  );
}

/** The period as a person reads it, in their own locale. */
export function PeriodText({ value }: { value: Range }) {
  const { t, i18n } = useTranslation();
  if (periodProblem(value) === 'incomplete') return t('export.datesMissing');
  const day = (iso: string) => formatDate(new Date(`${iso}T00:00:00`), i18n.language, LONG_DATE);
  return value.from === value.to ? day(value.from) : t('export.periodRange', { from: day(value.from), to: day(value.to) });
}

export function FileLanguageField({ value, onChange }: { value: ExportLang; onChange: (next: ExportLang) => void }) {
  const { t } = useTranslation();
  const id = useId();
  return (
    <Field htmlFor={id} label={t('export.language')}>
      <Select id={id} value={value} onChange={(e) => onChange(e.target.value as ExportLang)}>
        {(['he', 'en'] as const).map((l) => (
          <option key={l} value={l}>
            {EXPORT_LANG_NAME[l]}
          </option>
        ))}
      </Select>
    </Field>
  );
}

export function ServiceRowsField({ value, onChange }: { value: ServiceRowMode; onChange: (next: ServiceRowMode) => void }) {
  const { t } = useTranslation();
  const id = useId();
  return (
    <Field htmlFor={id} label={t('export.serviceRows')}>
      <Select id={id} value={value} onChange={(e) => onChange(e.target.value as ServiceRowMode)}>
        <option value="grouped">{t('jobs.grouped')}</option>
        <option value="separate">{t('jobs.separate')}</option>
      </Select>
    </Field>
  );
}

/** An optional group of settings, closed until asked for; its current value stays readable on the row. */
export function SettingsDisclosure({
  title,
  value,
  children,
}: {
  title: string;
  /** `undefined` while loading: the row keeps its place. */
  value: string | undefined;
  children: ReactNode;
}) {
  return (
    <details className="group border-t border-line">
      <summary className="flex min-h-control-lg cursor-pointer list-none items-center justify-between gap-3 rounded-lg text-sm font-semibold text-ink-900 [&::-webkit-details-marker]:hidden">
        <span>{title}</span>
        <span className="flex min-w-0 items-center gap-2 font-medium text-ink-600">
          {value ?? <Skeleton className="h-4 w-16" />}
          <Icon
            name="chevronDown"
            size={18}
            className="shrink-0 text-ink-500 transition-transform duration-150 group-open:rotate-180 motion-reduce:transition-none"
          />
        </span>
      </summary>
      <div className="space-y-3 pb-5">{children}</div>
    </details>
  );
}
