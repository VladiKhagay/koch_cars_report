import { describe, expect, it } from 'vitest';
import { backTarget, patchParams, readDate, readIds, readPage, readSort, readWorker, writeSort } from './listParams';

const ID = '0b6f3c1e-8a2d-4e5f-9a1b-2c3d4e5f6a7b';
const p = (s: string) => new URLSearchParams(s);

describe('readWorker', () => {
  it('reads a user id or a typed name, never both', () => {
    expect(readWorker(ID)).toEqual({ workerId: ID, workerLabel: '' });
    expect(readWorker("label:ג'ורג', O.")).toEqual({ workerId: '', workerLabel: "ג'ורג', O." });
    expect(readWorker(`label:${ID}`)).toEqual({ workerId: '', workerLabel: ID });
  });

  it('counts characters as the database does, so a long name with emoji still filters', () => {
    const name = '🚗'.repeat(60);
    expect(readWorker(`label:${name}`).workerLabel).toBe(name);
  });

  it('reads garbage as no filter', () => {
    for (const bad of [null, '', 'Moshe', 'label:', 'label:a\0b', `label:a${String.fromCharCode(0x202e)}b`, `label:${'x'.repeat(61)}`])
      expect(readWorker(bad)).toEqual({ workerId: '', workerLabel: '' });
  });
});

describe('readPage', () => {
  it('is 0-based from a 1-based URL page, page 1 when absent', () => {
    expect(readPage(p(''))).toBe(0);
    expect(readPage(p('page=1'))).toBe(0);
    expect(readPage(p('page=3'))).toBe(2);
  });
  it('reads garbage as page 1', () => {
    for (const bad of ['-1', 'abc', '0', '2.5', '', '1e3', ' 2', '99999999999999999999']) expect(readPage(p(`page=${encodeURIComponent(bad)}`))).toBe(0);
  });
});

describe('readDate', () => {
  it('keeps YYYY-MM-DD only', () => {
    expect(readDate('2026-11-29')).toBe('2026-11-29');
    expect(readDate('x')).toBe('');
    expect(readDate('2026-1-2')).toBe('');
    expect(readDate(null)).toBe('');
    expect(readDate('2026-02-30')).toBe('');
    expect(readDate('2024-02-29')).toBe('2024-02-29');
  });
});

describe('readIds', () => {
  it('keeps only UUIDs', () => {
    expect(readIds(`${ID},notauuid,,${ID.toUpperCase()}`)).toEqual([ID, ID.toUpperCase()]);
    expect(readIds('notauuid')).toEqual([]);
    expect(readIds(null)).toEqual([]);
  });
});

describe('patchParams', () => {
  it('sets, deletes empties and drops the page on a filter change', () => {
    const next = patchParams(p('q=a&page=3&from=2026-01-01'), { q: 'b', from: '', svc: null });
    expect(next.toString()).toBe('q=b');
  });
  it('keeps the page with keepPage, or when the patch sets it', () => {
    expect(patchParams(p('q=a&page=3'), {}, { keepPage: true }).get('page')).toBe('3');
    expect(patchParams(p('q=a&page=3'), { page: '4' }).get('page')).toBe('4');
    expect(patchParams(p('q=a&page=3'), { page: null }, { keepPage: true }).has('page')).toBe(false);
  });
  it('does not mutate its input', () => {
    const prev = p('page=2');
    patchParams(prev, { q: 'x' });
    expect(prev.get('page')).toBe('2');
  });
});

describe('backTarget', () => {
  it('steps back only when the job was opened from a list', () => {
    expect(backTarget({ fromList: true }, '/jobs')).toBe(-1);
    expect(backTarget(null, '/dashboard')).toBe('/dashboard');
    expect(backTarget(undefined, '/jobs')).toBe('/jobs');
    expect(backTarget({ fromList: 'yes' }, '/jobs')).toBe('/jobs');
  });
});

describe('readSort / writeSort', () => {
  const KEYS = ['created_at', 'plate', 'brand'] as const;
  const DEF = { key: 'created_at', asc: false } as const;
  it('reads allowlisted keys, `-` = descending', () => {
    expect(readSort('plate', KEYS, DEF)).toEqual({ key: 'plate', asc: true });
    expect(readSort('-brand', KEYS, DEF)).toEqual({ key: 'brand', asc: false });
    expect(readSort(null, KEYS, DEF)).toBe(DEF);
  });
  it('reads anything else as the default, prototype keys included', () => {
    for (const bad of ['evil', 'constructor', '-toString', '__proto__', '--plate', 'plate;drop']) expect(readSort(bad, KEYS, DEF)).toBe(DEF);
  });
  it('never writes the default', () => {
    expect(writeSort(DEF, DEF)).toBeNull();
    expect(writeSort({ key: 'created_at', asc: true }, DEF)).toBe('created_at');
    expect(writeSort({ key: 'plate', asc: false }, DEF)).toBe('-plate');
  });
});

describe('list params: edge cases', () => {
  it('readPage: zero-padded digits read as the number, signs and spaces as page 1', () => {
    expect(readPage(p('page=0003'))).toBe(2);
    expect(readPage(p('page=999999'))).toBe(999998);
    for (const bad of ['+3', '3 ', '1000000', '0x10']) expect(readPage(p(`page=${encodeURIComponent(bad)}`))).toBe(0);
  });

  it('readSort: a bare or empty sort is the default', () => {
    const DEF = { key: 'created_at', asc: false } as const;
    for (const bad of ['-', '']) expect(readSort(bad, ['created_at', 'plate'] as const, DEF)).toBe(DEF);
  });

  // AC-9: the dates go into `new Date(...).toISOString()` (applyJobFilters), which
  // throws on an impossible date and leaves the list on a skeleton forever.
  it('readDate: an impossible calendar date reads as no date', () => {
    for (const bad of ['2026-13-45', '2026-00-10', '9999-99-99']) expect(readDate(bad)).toBe('');
  });

  it('patchParams keeps untouched params and drops only the page', () => {
    const next = patchParams(p(`q=a&sort=-plate&page=2&worker=${ID}`), { svc: ID });
    expect(next.get('q')).toBe('a');
    expect(next.get('sort')).toBe('-plate');
    expect(next.get('worker')).toBe(ID);
    expect(next.get('svc')).toBe(ID);
    expect(next.has('page')).toBe(false);
  });

  it('patchParams: undefined deletes, absent null is a no-op, a patch setting page keeps it', () => {
    expect(patchParams(p('q=a&svc=x'), { svc: undefined }).toString()).toBe('q=a');
    expect(patchParams(p('q=a'), { from: null }, { keepPage: true }).toString()).toBe('q=a');
    expect(patchParams(p('page=3'), { q: 'x', page: '2' }).toString()).toBe('page=2&q=x');
  });

  it('patchParams round-trips non-ASCII and reserved characters in q', () => {
    for (const q of ['Тойота', 'טויוטה', 'a&b=c', '1+2 3', '%20']) {
      const next = new URLSearchParams(patchParams(p(''), { q }).toString());
      expect(next.get('q')).toBe(q);
    }
  });
});
