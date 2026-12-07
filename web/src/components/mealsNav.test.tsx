import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => `t:${key}` }) }));
// ui.tsx pulls in the i18n bootstrap (language switcher); not needed here.
vi.mock('../lib/i18n', () => ({ LANGUAGES: [], setLanguage: () => {} }));
vi.mock('../lib/supabase', () => ({ supabase: {} }));

const { default: AdminTabs } = await import('./AdminTabs');
const { default: MonthNav } = await import('./MonthNav');

describe('AdminTabs (AC-15)', () => {
  it('links an admin to Meals', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter initialEntries={['/meals']}>
        <AdminTabs active="meals" />
      </MemoryRouter>,
    );
    expect(html).toContain('href="/meals"');
    expect(html).toContain('t:admin.meals');
  });
});

describe('MonthNav max (AC-4, UI side)', () => {
  const nextDisabled = (month: string, max: string) => {
    const html = renderToStaticMarkup(<MonthNav month={month} max={max} onChange={() => {}} />);
    const next = html.split('<button').find((b) => b.includes('t:myJobs.nextMonth')) ?? '';
    expect(html).toContain(`max="${max}"`);
    return /\sdisabled=""/.test(next);
  };

  it('refuses stepping past max', () => {
    expect(nextDisabled('2026-12', '2026-12')).toBe(true);
  });

  it('allows stepping when max (Israel month) is ahead of the shown month', () => {
    expect(nextDisabled('2026-12', '2027-01')).toBe(false);
  });
});
