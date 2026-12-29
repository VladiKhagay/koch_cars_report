import { useTranslation } from 'react-i18next';
import TabLinks, { type TabLink } from './TabLinks';

export default function AdminTabs({ active }: { active: 'users' | 'services' | 'sites' | 'meals' | 'settings' }) {
  const { t } = useTranslation();
  const tabs: TabLink[] = [
    { key: 'users', to: '/admin/users', label: t('admin.users'), icon: 'users' },
    { key: 'services', to: '/services', label: t('admin.services'), icon: 'tag' },
    { key: 'sites', to: '/admin/sites', label: t('admin.sites'), icon: 'grid' },
    { key: 'meals', to: '/meals', label: t('admin.meals'), icon: 'utensils' },
    { key: 'settings', to: '/admin/settings', label: t('settings.tab'), icon: 'settings' },
  ];

  return <TabLinks tabs={tabs} active={active} label={t('nav.admin')} />;
}
