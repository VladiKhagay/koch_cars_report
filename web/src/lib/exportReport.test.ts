import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getExportLang, setExportLang } from './excelFile';
import { periodBounds, periodProblem, reportFromParam } from './exportReport';
import { getServiceRowMode, setServiceRowMode } from './serviceRows';

describe('reportFromParam', () => {
  it('opens worker payments for an admin only', () => {
    expect(reportFromParam('payments', true)).toBe('payments');
    expect(reportFromParam('payments', false)).toBe('customer');
  });
  it('falls back to the customer report', () => {
    expect(reportFromParam(null, true)).toBe('customer');
    expect(reportFromParam('junk', true)).toBe('customer');
  });
});

describe('export period', () => {
  it('needs both ends, in order', () => {
    expect(periodProblem({ from: '', to: '2026-12-31' })).toBe('incomplete');
    expect(periodProblem({ from: '2026-12-01', to: '' })).toBe('incomplete');
    expect(periodProblem({ from: '2027-01-01', to: '2026-12-31' })).toBe('reversed');
    expect(periodProblem({ from: '2026-12-31', to: '2026-12-31' })).toBeNull();
  });
  it('covers whole local days, both ends included', () => {
    const { fromIso, toIso } = periodBounds({ from: '2026-12-01', to: '2026-12-31' });
    expect(new Date(fromIso)).toEqual(new Date(2026, 11, 1, 0, 0, 0, 0));
    expect(new Date(toIso)).toEqual(new Date(2026, 11, 31, 23, 59, 59, 999));
  });
});

describe('each report keeps its own settings', () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('language: starts from the general choice, then changes alone', () => {
    setExportLang('u1', 'en');
    expect(getExportLang('u1', 'customer')).toBe('en');
    setExportLang('u1', 'he', 'customer');
    expect(getExportLang('u1', 'customer')).toBe('he');
    expect(getExportLang('u1', 'payments')).toBe('en');
    expect(getExportLang('u1')).toBe('en');
  });

  it('row mode: one row per service whatever the jobs grid shows, then changes alone', () => {
    setServiceRowMode('grouped');
    expect(getServiceRowMode('customer')).toBe('separate');
    expect(getServiceRowMode('payments')).toBe('separate');
    setServiceRowMode('grouped', 'payments');
    expect(getServiceRowMode('payments')).toBe('grouped');
    expect(getServiceRowMode('customer')).toBe('separate');
    setServiceRowMode('separate', 'payments');
    expect(getServiceRowMode()).toBe('grouped');
  });
});
