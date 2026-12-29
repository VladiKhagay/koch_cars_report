import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { reportFromParam } from '../lib/exportReport';
import TabLinks from '../components/TabLinks';
import { Page, PageHeading } from '../components/ui';
import ExportCustomer from './ExportCustomer';
import ExportPayments from './ExportPayments';

/** Two unrelated files on two tabs. Worker pay is admin only, so everyone else gets the customer report and no tabs. */
export default function Export() {
  const { t } = useTranslation();
  const { appUser } = useAuth();
  const [params] = useSearchParams();
  const isAdmin = appUser?.role === 'admin';
  const report = reportFromParam(params.get('report'), isAdmin);

  return (
    <Page width="list">
      <PageHeading>{t('export.title')}</PageHeading>
      {isAdmin && (
        <TabLinks
          label={t('export.title')}
          active={report}
          tabs={[
            { key: 'customer', to: '/export', label: t('export.customerTitle'), icon: 'clipboard' },
            { key: 'payments', to: '/export?report=payments', label: t('export.paymentsTitle'), icon: 'users' },
          ]}
        />
      )}
      {/* Both stay mounted: switching tabs must not lose a picked worker or a file being made. */}
      <div hidden={report !== 'customer'}>
        <ExportCustomer />
      </div>
      {isAdmin && (
        <div hidden={report !== 'payments'}>
          <ExportPayments />
        </div>
      )}
    </Page>
  );
}
