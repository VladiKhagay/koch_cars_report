import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router-dom';
import { useBack } from '../lib/listParams';
import { CARASSO_JOBS_VIEW, CARASSO_JOB_COLUMNS, fetchAppSettings } from '../lib/carasso';
import { serviceName } from '../lib/serviceName';
import type { CarassoJob } from '../lib/types';
import Icon from '../components/Icon';
import JobMedia from '../components/JobMedia';
import { formatMoney } from '../components/money';
import { supabase } from '../lib/supabase';
import { Button, Card, DetailRow, EmptyState, Page, SectionHeading, Skeleton } from '../components/ui';

/**
 * Carasso's read-only job. Everything comes from `jobs_carasso` (no pay, no
 * manager note, no duplicate flag, no deleted jobs), so there is nothing here
 * to hide in the markup: what the database withholds simply is not present.
 * The crew is null while the admin hides worker names, and the prices are
 * null while the admin hides client prices (0038); the price card then goes
 * too, rather than showing empty prices.
 */
export default function CarassoJobDetail() {
  const { t, i18n } = useTranslation();
  const { id } = useParams<{ id: string }>();
  // Back to the list with its filters, page and scroll when opened from it.
  const back = useBack('/jobs');
  const [job, setJob] = useState<CarassoJob | null>(null);
  const [loading, setLoading] = useState(true);
  /* Hidden until the settings say otherwise, so the card never flashes in. */
  const [hidePrices, setHidePrices] = useState(true);

  useEffect(() => {
    let live = true;
    void fetchAppSettings().then((s) => {
      if (live) setHidePrices(s.hideClientPrices);
    });
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    if (!id) return;
    let live = true;
    setLoading(true);
    void supabase
      .from(CARASSO_JOBS_VIEW)
      .select(CARASSO_JOB_COLUMNS)
      .eq('id', id)
      .maybeSingle()
      .then(({ data }) => {
        if (!live) return;
        setJob((data as unknown as CarassoJob | null) ?? null);
        setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [id]);

  if (loading) {
    return (
      <Page width="list">
        <Skeleton className="h-7 w-48" />
        <Skeleton className="h-44" />
        <Skeleton className="h-40" />
      </Page>
    );
  }

  if (!job) {
    return (
      <Page width="list">
        <EmptyState
          icon="alertCircle"
          title={t('jobDetail.notFoundTitle')}
          body={t('jobDetail.notFoundBody')}
          action={
            <Button variant="secondary" icon="chevronLeft" onClick={() => back.go()}>
              {t('jobDetail.back')}
            </Button>
          }
        />
      </Page>
    );
  }

  const service = job.service_name_en
    ? serviceName({ name_en: job.service_name_en, name_ru: job.service_name_ru, name_he: job.service_name_he }, i18n.language)
    : null;

  return (
    <Page width="list">
      <div className="space-y-2">
        <Link
          to="/jobs"
          onClick={back.onLinkClick}
          className="inline-flex min-h-tap items-center gap-1.5 text-sm font-semibold text-ink-700 hover:text-ink-900"
        >
          <Icon name="chevronLeft" size={18} className="rtl:-scale-x-100" />
          {t('jobDetail.back')}
        </Link>
        <h1 className="font-mono text-xl font-semibold tracking-wide text-ink-900 sm:text-2xl">
          {job.plate ?? job.vin ?? '—'}
          <span className="ms-3 font-sans text-sm font-normal tracking-normal text-ink-600 sm:text-base">
            {job.brand ?? '—'}
          </span>
        </h1>
      </div>

      <div className="grid gap-4 md:grid-cols-2 md:items-start">
        <div className="space-y-4">
          <JobMedia jobId={job.id} downloadName={`${job.plate ?? job.vin ?? job.id}_${job.created_at.slice(0, 10)}`} />
        </div>

        <div className="space-y-4">
          <Card>
            <SectionHeading icon="clipboard">{t('jobDetail.details')}</SectionHeading>
            <dl className="space-y-3">
              <DetailRow label={t('jobDetail.date')} value={new Date(job.created_at).toLocaleString(i18n.language, { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })} />
              <DetailRow label={t('newJob.site')} value={job.site_name} />
              <DetailRow label={t('jobDetail.service')} value={service || '—'} />
              <DetailRow label={t('newJob.plate')} value={job.plate ?? '—'} mono />
              <DetailRow label={t('newJob.vin')} value={job.vin ?? '—'} mono />
              <DetailRow label={t('newJob.brand')} value={job.brand ?? '—'} />
              {job.billing_code && <DetailRow label={t('jobDetail.billingCode')} value={job.billing_code} mono />}
              {job.crew && <DetailRow label={t('jobDetail.crew')} value={job.crew} />}
              {job.worker_note && <DetailRow label={t('jobDetail.workerNote')} value={job.worker_note} />}
            </dl>
          </Card>

          {!hidePrices && (
            <Card>
              <SectionHeading icon="tag">{t('jobDetail.clientPrices')}</SectionHeading>
              <dl className="space-y-3">
                <DetailRow label={t('prices.unit')} value={formatMoney(job.client_unit_price, i18n.language)} />
                <DetailRow label={t('prices.total')} value={formatMoney(job.client_total_price, i18n.language)} />
              </dl>
            </Card>
          )}
        </div>
      </div>
    </Page>
  );
}
