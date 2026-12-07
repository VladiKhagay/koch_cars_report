import { useTranslation } from 'react-i18next';
import { dayKey, monthKey, shiftMonth } from '../lib/dateRange';
import { IconButton, fieldClass } from './ui';

/**
 * Step a screen through calendar months (shared by My Jobs and My Stats). The
 * middle element is a native month picker; the arrows are what gets used. Labels
 * stay under `myJobs.*`, where they exist in all three locales.
 */
export default function MonthNav({
  month,
  onChange,
  className = '',
  max,
  disabled = false,
}: {
  /** `yyyy-mm`. */
  month: string;
  onChange: (month: string) => void;
  className?: string;
  /** Latest month that can be opened, `yyyy-mm`; defaults to the device's current month. */
  max?: string;
  /** Freeze the month (both arrows and the picker). */
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  // Nothing has been logged in a month that hasn't started.
  const currentMonth = max ?? monthKey(dayKey(new Date()));

  return (
    <div className={`flex items-center gap-2 ${className}`}>
      <IconButton
        icon="chevronLeft"
        variant="secondary"
        label={t('myJobs.prevMonth')}
        disabled={disabled}
        onClick={() => onChange(shiftMonth(month, -1))}
      />
      <input
        type="month"
        value={month}
        max={currentMonth}
        aria-label={t('myJobs.month')}
        disabled={disabled}
        onChange={(e) => e.target.value && onChange(e.target.value)}
        className={`${fieldClass} flex-1 text-center font-semibold`}
      />
      <IconButton
        icon="chevronRight"
        variant="secondary"
        label={t('myJobs.nextMonth')}
        disabled={disabled || month >= currentMonth}
        onClick={() => onChange(shiftMonth(month, 1))}
      />
    </div>
  );
}
