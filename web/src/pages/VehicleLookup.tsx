import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { supabase } from '../lib/supabase';
import { serviceName } from '../lib/serviceName';
import { Button, Card, EmptyState, Page, PageHeading, SearchField, SectionHeading, SkeletonList } from '../components/ui';
import { formatDate } from '../lib/formatDate';
import Icon from '../components/Icon';
import { LOOKUP_MIN, crewLine, groupByVehicle, lookupQuery } from '../lib/search';

/** One row of `lookup_vehicle` (0018; partial match from 0037; crew from 0045). Never email, ids, pay or notes. */
interface LookupRow {
  created_at: string;
  site_name: string;
  plate: string | null;
  vin: string | null;
  brand: string | null;
  service_name_en: string | null;
  service_name_ru: string | null;
  service_name_he: string | null;
  /** Who worked on it, worker first (0045). Undefined on a database before 0045. */
  crew?: string | null;
}

/** "Has this car been done before?" across every site. Goes through a security definer RPC (workers read only their own jobs, 0003) returning date, site, car, service and who worked on it, never email, ids, pay or notes. */
export default function VehicleLookup() {
  const { t, i18n } = useTranslation();
  const [query, setQuery] = useState('');
  const [rows, setRows] = useState<LookupRow[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const normalized = lookupQuery(query);
  const tooShort = normalized.length < LOOKUP_MIN;
  // Only once something is typed: the lead already states the minimum.
  const showHint = tooShort && query.trim() !== '';

  // One RPC per Search press, never per keystroke. The server re-normalises and returns nothing under LOOKUP_MIN.
  async function search(e: FormEvent) {
    e.preventDefault();
    if (tooShort) return;
    setLoading(true);
    setError(false);
    const { data, error: rpcError } = await supabase.rpc('lookup_vehicle', { p_query: normalized });
    setLoading(false);
    if (rpcError) {
      setError(true);
      setRows(null);
      return;
    }
    setRows((data ?? []) as LookupRow[]);
  }

  return (
    <Page>
      <PageHeading lead={t('lookup.lead')}>{t('lookup.title')}</PageHeading>

      <form onSubmit={search} className="flex gap-2">
        <SearchField
          value={query}
          onChange={setQuery}
          label={t('lookup.label')}
          className="flex-1"
          describedBy={showHint ? 'lookup-hint' : undefined}
        />
        <Button type="submit" busy={loading} disabled={tooShort}>
          {t('lookup.search')}
        </Button>
      </form>
      {showHint && (
        <p id="lookup-hint" className="text-sm text-ink-600">
          {t('lookup.hint', { min: LOOKUP_MIN })}
        </p>
      )}

      {error && <p role="alert" className="text-sm text-danger-600">{t('lookup.error')}</p>}

      {loading ? (
        <SkeletonList />
      ) : rows && rows.length === 0 ? (
        <EmptyState icon="search" title={t('lookup.notFound')} body={t('lookup.notFoundBody')} />
      ) : rows ? (
        <section aria-live="polite">
          <SectionHeading>
            {t('lookup.results')} ({rows.length})
          </SectionHeading>
          <div className="space-y-4">
            {groupByVehicle(rows).map((car) => (
              <Card key={`${car.plate}|${car.vin}`} padding={false}>
                <div className="border-b border-line px-4 py-3">
                  <h3 dir="ltr" className="font-mono font-semibold text-ink-900 [overflow-wrap:anywhere] rtl:text-end">
                    {car.plate ?? car.vin ?? '—'}
                  </h3>
                  {(car.plate ? [car.vin, car.brand] : [car.brand]).some(Boolean) && (
                    <p dir="ltr" className="font-mono text-sm text-ink-600 [overflow-wrap:anywhere] rtl:text-end">
                      {(car.plate ? [car.vin, car.brand] : [car.brand]).filter(Boolean).join(' · ')}
                    </p>
                  )}
                </div>
                <ul className="divide-y divide-line">
                  {car.jobs.map((r, i) => (
                    <li key={i} className="space-y-1 px-4 py-3">
                      <div className="flex items-baseline justify-between gap-x-4">
                        <span className="min-w-0 font-medium text-ink-900">
                          {serviceName(
                            r.service_name_en
                              ? { name_en: r.service_name_en, name_ru: r.service_name_ru, name_he: r.service_name_he }
                              : null,
                            i18n.language,
                          ) ?? '—'}
                        </span>
                        <span className="shrink-0 text-sm text-ink-600 tabular-nums">
                          {formatDate(r.created_at, i18n.language)}
                        </span>
                      </div>
                      <div className="space-y-1 text-sm text-ink-600">
                        <p className="flex min-w-0 items-start gap-1.5">
                          <Icon name="mapPin" size={16} className="mt-0.5 shrink-0 text-ink-500" />
                          <span className="min-w-0">
                            {t('lookup.site')} <bdi>{r.site_name}</bdi>
                          </span>
                        </p>
                        {crewLine(r.crew) && (
                          <p className="flex min-w-0 items-start gap-1.5">
                            <Icon name="users" size={16} className="mt-0.5 shrink-0 text-ink-500" />
                            <span className="min-w-0">
                              {t('lookup.workedBy')} <bdi>{crewLine(r.crew)}</bdi>
                            </span>
                          </p>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              </Card>
            ))}
          </div>
        </section>
      ) : null}
    </Page>
  );
}
