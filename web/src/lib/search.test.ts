import { describe, expect, it } from 'vitest';
import { LOOKUP_MIN, crewLine, groupByVehicle, lookupQuery, searchTerm } from './search';

describe('searchTerm', () => {
  it('keeps ordinary plate and VIN queries intact', () => {
    expect(searchTerm('12345678')).toBe('12345678');
    expect(searchTerm('WVWZZZ1JZXW000001')).toBe('WVWZZZ1JZXW000001');
  });

  // Plates are stored bare, so the printed spelling has to be collapsed or it
  // matches nothing.
  it('drops separators from an all-digit term', () => {
    expect(searchTerm('123-45-678')).toBe('12345678');
    expect(searchTerm('123 45 678')).toBe('12345678');
  });

  it('leaves hyphens alone when the term has letters — billing codes use them', () => {
    expect(searchTerm('KC-2024-17')).toBe('KC-2024-17');
  });

  it('keeps non-Latin letters so worker-language terms survive', () => {
    expect(searchTerm('Иванов')).toBe('Иванов');
    expect(searchTerm('כהן')).toBe('כהן');
  });

  // The point of the function: these characters are PostgREST filter grammar,
  // not data. Leaking any one of them lets the search box rewrite the query.
  it('strips characters that would break out of an or= filter', () => {
    expect(searchTerm('a,vin.ilike.*')).toBe('avinilike');
    expect(searchTerm('x),(deleted_at.is.null')).toBe('xdeletedatisnull');
    // SQL LIKE wildcards go too — otherwise the box is a scan-everything button.
    expect(searchTerm('%_*')).toBe('');
    expect(searchTerm('"quoted"')).toBe('quoted');
  });

  it('collapses whitespace and trims', () => {
    expect(searchTerm('  ab   cd  ')).toBe('ab cd');
  });

  it('caps length so a pasted essay never reaches the URL', () => {
    expect(searchTerm('a'.repeat(200))).toHaveLength(40);
  });
});

describe('lookupQuery', () => {
  it('upper-cases and keeps only A-Z and 0-9, as lookup_vehicle (0037)', () => {
    expect(lookupQuery(' wvw-zzz 1j ')).toBe('WVWZZZ1J');
    expect(lookupQuery('123-45-678')).toBe('12345678');
  });

  it('drops LIKE metacharacters, quotes and SQL-looking input', () => {
    expect(lookupQuery('%_\\%')).toBe('');
    expect(lookupQuery("' or '1'='1")).toBe('OR11');
    expect(lookupQuery("'; drop table jobs;--")).toBe('DROPTABLEJOBS');
  });

  it('counts only kept characters toward the minimum', () => {
    expect(lookupQuery('12-3').length).toBeLessThan(LOOKUP_MIN);
    expect(lookupQuery('1234').length).toBe(LOOKUP_MIN);
    expect(lookupQuery('אבגד').length).toBe(0);
  });
});

describe('crewLine', () => {
  // undefined = a database before 0045 (no crew column): the line must hide, not crash.
  it('hides the line when there is no one to show', () => {
    expect(crewLine(undefined)).toBeNull();
    expect(crewLine(null)).toBeNull();
    expect(crewLine('')).toBeNull();
    expect(crewLine('  ')).toBeNull();
    // The database only btrims spaces, so tabs/newlines/NBSP-only names can still arrive.
    expect(crewLine('\t\n\u00a0')).toBeNull();
  });

  it('keeps a single name and inner spacing as sent', () => {
    expect(crewLine('Fixture Label')).toBe('Fixture Label');
    expect(crewLine('Ann  Lee,Bob')).toBe('Ann  Lee,Bob');
  });

  it('shows the names, trimmed', () => {
    expect(crewLine(' Ivan Petrov, Dana Cohen ')).toBe('Ivan Petrov, Dana Cohen');
  });
});

describe('groupByVehicle', () => {
  const row = (plate: string | null, vin: string | null, brand: string | null, id: number) => ({ plate, vin, brand, id });

  it('groups jobs of the same car, keeping first-seen car order and job order', () => {
    const groups = groupByVehicle([
      row('111', 'VINA', 'VW', 1),
      row('222', 'VINB', null, 2),
      row('111', 'VINA', 'VW', 3),
      row('222', 'VINB', 'Kia', 4),
    ]);
    expect(groups.map((g) => g.plate)).toEqual(['111', '222']);
    expect(groups[0].jobs.map((j) => j.id)).toEqual([1, 3]);
    // Brand comes from the first job that has one.
    expect(groups[1].brand).toBe('Kia');
  });

  it('keeps a job missing its plate as its own car (known shortcut)', () => {
    expect(groupByVehicle([row('111', 'VINA', null, 1), row(null, 'VINA', null, 2)])).toHaveLength(2);
  });

  it('returns nothing for no rows', () => {
    expect(groupByVehicle([])).toEqual([]);
  });
});
