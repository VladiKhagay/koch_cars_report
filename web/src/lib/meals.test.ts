import { describe, expect, it, vi } from 'vitest';
import en from '../locales/en.json';
import ru from '../locales/ru.json';
import he from '../locales/he.json';

// meals.ts re-exports the name cleaner from workerJobs, which imports the client.
vi.mock('./supabase', () => ({ supabase: {} }));

const { mealErrorKey, buildMealSheet, mergeMealRows, clampCount, cleanMealName, israelMonth, mealFileName, mealRows, mealSheetTitle, monthStart } = await import('./meals');

describe('mealRows', () => {
  const roster = [
    { id: 'b', name: 'Boris', deleted_at: null },
    { id: 'a', name: 'Anna', deleted_at: null },
    { id: 'd', name: 'Dan', deleted_at: '2026-11-02T10:00:00Z' },
    { id: 'z', name: 'Zero', deleted_at: '2026-11-02T10:00:00Z' },
    { id: 'g', name: 'Gone', deleted_at: '2026-11-02T10:00:00Z' },
  ];

  it('lists live names (missing = 0) and deleted names only with a count above 0, by name', () => {
    const rows = mealRows(roster, [
      { roster_id: 'b', count: 4 },
      { roster_id: 'd', count: 2 },
      { roster_id: 'z', count: 0 },
    ]);
    expect(rows).toEqual([
      { id: 'a', name: 'Anna', count: 0, deleted: false },
      { id: 'b', name: 'Boris', count: 4, deleted: false },
      { id: 'd', name: 'Dan', count: 2, deleted: true },
    ]);
  });
});

describe('clampCount', () => {
  it('keeps an integer within 0..999', () => {
    expect(clampCount(-1)).toBe(0);
    expect(clampCount(0)).toBe(0);
    expect(clampCount(999)).toBe(999);
    expect(clampCount(1000)).toBe(999);
    expect(clampCount(3.7)).toBe(3);
    expect(clampCount(Number.NaN)).toBe(0);
    expect(clampCount(Number('abc'))).toBe(0);
  });
});

describe('months', () => {
  it('stores the first of the month', () => {
    expect(monthStart('2026-12')).toBe('2026-12-01');
    expect(monthStart('2026-12-15')).toBe('2026-12-01');
  });

  it('turns the month at midnight Israel time, not UTC', () => {
    expect(israelMonth(new Date('2026-11-30T22:30:00Z'))).toBe('2026-12');
    expect(israelMonth(new Date('2026-11-30T21:30:00Z'))).toBe('2026-11');
  });
});

describe('buildMealSheet', () => {
  const rows = [
    { site: 'North', name: 'Anna', count: 3 },
    { site: 'North', name: 'Boris', count: 0 },
    { site: 'South', name: 'Dan', count: 5 },
  ];

  it('per site: title, header, count > 0 only, numeric total', () => {
    expect(buildMealSheet(rows, 'North — 2026-12', 'en', false)).toEqual([
      ['North — 2026-12'],
      ['Worker', 'Vouchers'],
      ['Anna', 3],
      ['Dan', 5],
      ['Total', 8],
    ]);
  });

  it('all sites: adds the Site column', () => {
    expect(buildMealSheet(rows, 'All sites', 'en', true)).toEqual([
      ['All sites'],
      ['Site', 'Worker', 'Vouchers'],
      ['North', 'Anna', 3],
      ['South', 'Dan', 5],
      ['Total', '', 8],
    ]);
  });

  it('writes Hebrew headers for a Hebrew file', () => {
    const sheet = buildMealSheet(rows, 't', 'he', true);
    expect(sheet[1]).toEqual(['אתר', 'עובד', 'שוברים']);
    expect(sheet.at(-1)).toEqual(['סה"כ', '', 8]);
  });

  it('titles the sheet in the file language, not the UI language', () => {
    expect(mealSheetTitle('North', '2026-12-01', 'en')).toBe('Meal vouchers — North — 2026-12');
    expect(mealSheetTitle(null, '2026-12', 'he')).toBe('שוברי ארוחה — כל האתרים — 2026-12');
    expect(mealSheetTitle(null, '2026-12', 'en')).toBe('Meal vouchers — All sites — 2026-12');
  });

  it('an all-zero month is a header and a 0 total', () => {
    expect(buildMealSheet([{ name: 'A', count: 0 }], 't', 'en', false)).toEqual([['t'], ['Worker', 'Vouchers'], ['Total', 0]]);
  });
});

describe('mealFileName', () => {
  it('names the site and month, or all sites', () => {
    expect(mealFileName('North', '2026-12')).toBe('meals-North-2026-12.xlsx');
    expect(mealFileName(null, '2026-12-01')).toBe('meals-all-sites-2026-12.xlsx');
  });
});

describe('cleanMealName', () => {
  it('is the worker-label cleaner: trims, strips bidi marks, caps at 60', () => {
    expect(cleanMealName('  Иван‏ ')).toBe('Иван');
    expect(cleanMealName('x'.repeat(70))).toHaveLength(60);
  });
});

describe('mealErrorKey', () => {
  it('maps the database refusals to their message; other count failures name the person, other name failures are saveFailed', () => {
    expect(mealErrorKey('22023', 'count')).toBe('meals.futureMonth');
    expect(mealErrorKey('23505', 'name')).toBe('meals.duplicateName');
    expect(mealErrorKey('23514', 'name')).toBe('meals.invalidName');
    expect(mealErrorKey('23514', 'count')).toBe('meals.countSaveFailed');
    expect(mealErrorKey(undefined, 'name')).toBe('meals.saveFailed');
  });
});

// --- test-engineer additions: edge cases from the brief's ACs ---

describe('mealRows edges', () => {
  it('shows a re-added name next to its deleted twin that has a count (AC-13), each on its own id', () => {
    const rows = mealRows(
      [
        { id: 'old', name: 'anna', deleted_at: '2026-11-02T10:00:00Z' },
        { id: 'new', name: 'Anna', deleted_at: null },
      ],
      [{ roster_id: 'old', count: 3 }],
    );
    expect(rows.map((r) => [r.id, r.count, r.deleted]).sort()).toEqual([
      ['new', 0, false],
      ['old', 3, true],
    ]);
  });

  it('hides a deleted name with no count row that month (AC-5)', () => {
    expect(mealRows([{ id: 'd', name: 'Dan', deleted_at: '2026-11-02T10:00:00Z' }], [])).toEqual([]);
  });

  it('ignores a count whose roster row is not in the list', () => {
    expect(mealRows([{ id: 'a', name: 'Anna', deleted_at: null }], [{ roster_id: 'x', count: 9 }])).toEqual([
      { id: 'a', name: 'Anna', count: 0, deleted: false },
    ]);
  });

  it('sorts case-insensitively by locale, not by code unit', () => {
    const rows = mealRows(
      [
        { id: 'b', name: 'Boris', deleted_at: null },
        { id: 'a', name: 'anna', deleted_at: null },
      ],
      [],
    );
    expect(rows.map((r) => r.name)).toEqual(['anna', 'Boris']);
  });

  it('an empty roster is an empty grid', () => {
    expect(mealRows([], [])).toEqual([]);
  });
});

describe('clampCount edges', () => {
  it('truncates decimals toward zero and never yields -0', () => {
    expect(clampCount(999.9)).toBe(999);
    expect(clampCount(-0.5)).toBe(0);
    expect(clampCount(0.9)).toBe(0);
    expect(clampCount(-50)).toBe(0);
  });

  it('turns Infinity into 0 (not 999)', () => {
    expect(clampCount(Number.POSITIVE_INFINITY)).toBe(0);
    expect(clampCount(Number.NEGATIVE_INFINITY)).toBe(0);
  });

  it('takes what the count field hands it (digits only, then Number)', () => {
    const typed = (s: string) => clampCount(Number(s.replace(/\D/g, '')));
    expect(typed('')).toBe(0);
    expect(typed('007')).toBe(7);
    expect(typed('1a2')).toBe(12);
    expect(typed('-5')).toBe(5);
    expect(typed('999')).toBe(999);
  });
});

describe('israelMonth edges (AC-14)', () => {
  it('uses the summer offset (UTC+3)', () => {
    expect(israelMonth(new Date('2026-06-30T21:00:00Z'))).toBe('2026-07');
    expect(israelMonth(new Date('2026-06-30T20:59:59Z'))).toBe('2026-06');
  });

  it('rolls the year at Israel midnight', () => {
    expect(israelMonth(new Date('2026-12-31T22:00:00Z'))).toBe('2027-01');
    expect(israelMonth(new Date('2026-12-31T21:59:59Z'))).toBe('2026-12');
  });

  it('always yields a zero-padded yyyy-mm', () => {
    expect(israelMonth(new Date('2026-02-15T12:00:00Z'))).toBe('2026-02');
  });
});

describe('buildMealSheet edges (AC-8)', () => {
  it('keeps the caller order (does not sort)', () => {
    const sheet = buildMealSheet([{ name: 'Zed', count: 1 }, { name: 'Amy', count: 2 }], 't', 'en', false);
    expect(sheet.slice(2, 4)).toEqual([['Zed', 1], ['Amy', 2]]);
  });

  it('a site-less row in the all-sites file gets an empty Site cell', () => {
    expect(buildMealSheet([{ name: 'A', count: 2 }], 't', 'en', true)[2]).toEqual(['', 'A', 2]);
  });

  it('includes a deleted name that has a count (AC-5) and totals the 999 cap as a number', () => {
    const rows = mealRows(
      [
        { id: 'a', name: 'Anna', deleted_at: null },
        { id: 'd', name: 'Dan', deleted_at: '2026-11-02T10:00:00Z' },
      ],
      [
        { roster_id: 'a', count: 999 },
        { roster_id: 'd', count: 999 },
      ],
    );
    expect(buildMealSheet(rows, 't', 'en', false)).toEqual([['t'], ['Worker', 'Vouchers'], ['Anna', 999], ['Dan', 999], ['Total', 1998]]);
  });
});

describe('mealFileName / mealSheetTitle edges', () => {
  it('cuts a full date to yyyy-mm and keeps the site name as typed', () => {
    expect(mealFileName('צפון', '2026-12-01')).toBe('meals-צפון-2026-12.xlsx');
    expect(mealSheetTitle('North', '2026-12', 'he')).toBe('שוברי ארוחה — North — 2026-12');
  });
});

describe('cleanMealName matches 0044 meal_roster_name_check (AC-6)', () => {
  // Every code point the CHECK refuses anywhere in the name.
  const refused = [
    ...Array.from({ length: 0x1f }, (_, i) => i + 1),
    ...Array.from({ length: 0x9f - 0x7f + 1 }, (_, i) => i + 0x7f),
    0xad, 0x61c,
    ...Array.from({ length: 0x200f - 0x200b + 1 }, (_, i) => i + 0x200b),
    ...Array.from({ length: 0x202e - 0x2028 + 1 }, (_, i) => i + 0x2028),
    ...Array.from({ length: 0x2069 - 0x2060 + 1 }, (_, i) => i + 0x2060),
    0xfeff,
  ];
  // Spaces the CHECK refuses at either end.
  const edgeSpaces = [0x20, 0x09, 0xa0, 0x1680, ...Array.from({ length: 11 }, (_, i) => i + 0x2000), 0x202f, 0x205f, 0x3000];

  it('strips every refused character', () => {
    for (const cp of refused) expect(cleanMealName(`A${String.fromCodePoint(cp)}B`), cp.toString(16)).toBe('AB');
  });

  it('trims every space the CHECK refuses at the ends, keeps an inner one', () => {
    for (const cp of edgeSpaces) {
      const sp = String.fromCodePoint(cp);
      expect(cleanMealName(`${sp}Anna${sp}`), cp.toString(16)).toBe('Anna');
    }
    expect(cleanMealName('Anna Lee')).toBe('Anna Lee');
  });

  it('a blank or invisible-only name cleans to empty (the screen refuses it)', () => {
    expect(cleanMealName('   ')).toBe('');
    expect(cleanMealName('‏ ‮')).toBe('');
  });

  it('keeps the name as typed otherwise (case, script)', () => {
    expect(cleanMealName('ANNA ivanova')).toBe('ANNA ivanova');
    expect(cleanMealName('יוסי כהן')).toBe('יוסי כהן');
  });
});

describe('mealErrorKey edges', () => {
  it('a code only maps for its own kind; RLS and unknown codes are the generic failure', () => {
    expect(mealErrorKey('22023', 'name')).toBe('meals.saveFailed');
    expect(mealErrorKey('23505', 'count')).toBe('meals.countSaveFailed');
    expect(mealErrorKey('42501', 'count')).toBe('meals.countSaveFailed');
    expect(mealErrorKey('', 'count')).toBe('meals.countSaveFailed');
  });

  it('every key it can return exists in en, ru and he (AC-9)', () => {
    const keys = new Set(
      (['count', 'name'] as const).flatMap((k) => ['22023', '23505', '23514', undefined].map((c) => mealErrorKey(c, k))),
    );
    for (const dict of [en, ru, he]) {
      for (const key of keys) {
        const leaf = key.split('.').reduce<unknown>((o, p) => (o as Record<string, unknown>)?.[p], dict);
        expect(typeof leaf, key).toBe('string');
      }
    }
  });
});

describe('mergeMealRows (same person twice in the file)', () => {
  it('sums rows with the same name (trimmed, any case) at the same site, keeping the first spelling and place', () => {
    expect(
      mergeMealRows([
        { site: 'North', name: 'Иван', count: 2 },
        { site: 'North', name: 'Anna', count: 1 },
        { site: 'North', name: ' иван ', count: 3 },
        { site: 'South', name: 'Иван', count: 4 },
      ]),
    ).toEqual([
      { site: 'North', name: 'Иван', count: 5 },
      { site: 'North', name: 'Anna', count: 1 },
      { site: 'South', name: 'Иван', count: 4 },
    ]);
  });

  it('does not change its input', () => {
    const rows = [{ name: 'A', count: 1 }, { name: 'a', count: 2 }];
    mergeMealRows(rows);
    expect(rows).toEqual([{ name: 'A', count: 1 }, { name: 'a', count: 2 }]);
  });

  it('buildMealSheet merges per site and in the all-sites file, total unchanged', () => {
    const one = buildMealSheet([{ name: 'Dan', count: 2 }, { name: 'dan', count: 1 }], 't', 'en', false);
    expect(one).toEqual([['t'], ['Worker', 'Vouchers'], ['Dan', 3], ['Total', 3]]);
    const all = buildMealSheet(
      [{ site: 'N', name: 'Dan', count: 2 }, { site: 'S', name: 'Dan', count: 1 }, { site: 'N', name: 'DAN', count: 1 }],
      't', 'en', true,
    );
    expect(all).toEqual([['t'], ['Site', 'Worker', 'Vouchers'], ['N', 'Dan', 3], ['S', 'Dan', 1], ['Total', '', 4]]);
  });
});
