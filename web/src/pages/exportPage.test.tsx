import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import type { ColumnConfig } from '../lib/reportConfig';

let role = 'admin';
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => `t:${key}`, i18n: { language: 'en' } }),
}));
vi.mock('../lib/i18n', () => ({ LANGUAGES: [], setLanguage: () => {} }));
vi.mock('../lib/supabase', () => ({ supabase: {} }));
vi.mock('../context/AuthContext', () => ({ useAuth: () => ({ appUser: { id: 'u1', role, site_id: 's1' } }) }));

const { default: Export } = await import('./Export');
const { customerFileWarnings } = await import('./exportColumns');

function render(as: string, url = '/export') {
  role = as;
  return renderToStaticMarkup(
    <MemoryRouter initialEntries={[url]}>
      <Export />
    </MemoryRouter>,
  );
}

describe('export page', () => {
  it('gives an admin two tabs and marks the open one', () => {
    const html = render('admin', '/export?report=payments');
    expect(html).toMatch(/aria-current="page"[^>]*href="\/export\?report=payments"|href="\/export\?report=payments"[^>]*aria-current="page"/);
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
    expect(html.match(/<div hidden="">/g)).toHaveLength(1);
  });

  it.each(['manager', 'carasso'])('never renders worker pay for a %s, even by link', (as) => {
    const html = render(as, '/export?report=payments');
    expect(html).not.toContain('t:export.downloadPayments');
    expect(html).not.toContain('report=payments');
    expect(html).toContain('t:export.downloadCustomer');
    expect(html).not.toContain('hidden=""');
  });

  it('offers the row layout and saving columns to admins only', () => {
    expect(render('admin')).toContain('t:export.saveLayout');
    for (const as of ['manager', 'carasso']) {
      expect(render(as)).not.toContain('t:export.saveLayout');
      expect(render(as)).not.toContain('t:export.serviceRows');
    }
  });

  it('gives each report its own dates', () => {
    expect(render('admin').match(/type="date"/g)).toHaveLength(4);
    expect(render('manager').match(/type="date"/g)).toHaveLength(2);
  });
});

describe('customerFileWarnings', () => {
  const col = (key: ColumnConfig['key'], visible = true): ColumnConfig => ({ key, visible });
  it('warns only about columns that are on', () => {
    expect(customerFileWarnings([col('plate'), col('worker', false)])).toEqual([]);
    expect(customerFileWarnings([col('client_unit_price'), col('client_total_price'), col('worker'), col('worker_note')])).toEqual([
      'prices',
      'names',
      'notes',
    ]);
  });
});
