import { Link } from 'react-router-dom';
import Icon, { type IconName } from './Icon';

export interface TabLink {
  key: string;
  to: string;
  label: string;
  icon: IconName;
}

/**
 * The one tab row (admin area, export reports). Real links, so a tab can be
 * bookmarked or opened in a new window. `Link`, not `NavLink`: the caller says
 * which is active, and NavLink would mark every tab that differs only by query.
 */
export default function TabLinks({ tabs, active, label }: { tabs: TabLink[]; active: string; label?: string }) {
  return (
    <nav aria-label={label} className="flex flex-wrap gap-2 border-b border-line pb-3">
      {tabs.map((tab) => {
        const isActive = active === tab.key;
        return (
          <Link
            key={tab.key}
            to={tab.to}
            aria-current={isActive ? 'page' : undefined}
            className={`inline-flex min-h-tap items-center gap-2 rounded-lg border px-3.5 text-sm font-semibold transition-colors duration-150 ${
              isActive
                ? 'border-ink-900 bg-ink-900 text-surface'
                : 'border-line-strong bg-surface text-ink-800 hover:bg-ink-50'
            }`}
          >
            <Icon name={tab.icon} size={18} className={isActive ? '' : 'text-ink-500'} />
            {tab.label}
          </Link>
        );
      })}
    </nav>
  );
}
