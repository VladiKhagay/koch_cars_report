import { describe, expect, it } from 'vitest';
import {
  buildCustomerReport,
  buildMyJobsSheet,
  buildStatsSheet,
  buildWorkerPaymentReport,
  exportLocale,
  exportService,
  type Cell,
  type ExportJob,
} from './exports';
import { availableColumns, CUSTOMER_COLUMNS, resolveCustomerColumns } from './reportConfig';
import { expandJobRows } from './serviceRows';

const job = (over: Partial<ExportJob> = {}): ExportJob => ({
  created_at: '2026-03-04T09:30:00.000Z',
  plate: '12-345-67',
  vin: 'WVWZZZ1JZXW000001',
  brand: 'Volkswagen',
  billing_code: 'R-900',
  worker_price: 25,
  worker: { name: 'Dana' },
  service: { name_en: 'Full detail', catalog_number: 'SVC-001' },
  ...over,
});

/** Flattens a grid so a value can be searched for wherever it landed. */
const flat = (rows: Cell[][]) => rows.flat().map(String);

describe('buildMyJobsSheet', () => {
  const headers = ['Date', 'Plate', 'Brand', 'Service'];
  const row = { created_at: '2026-03-04T09:30:00.000Z', plate: '12-345-67', brand: 'Volkswagen', service: 'Full detail' };

  it('writes the grid columns in the grid order, with the date as a date', () => {
    const [header, cells] = buildMyJobsSheet([row], headers);
    expect(header).toEqual(headers);
    expect(cells[0]).toBeInstanceOf(Date);
    expect((cells[0] as Date).toISOString()).toBe(row.created_at);
    expect(cells.slice(1)).toEqual(['12-345-67', 'Volkswagen', 'Full detail']);
  });

  /* A car logged without a brand prints an empty cell — not "null", which is
     what a spreadsheet reader would take for the make of the car. */
  it('prints a missing brand as a blank cell', () => {
    const [, cells] = buildMyJobsSheet([{ ...row, brand: null }], headers);
    expect(cells[2]).toBe('');
  });

  /* The plate is optional (a car with no physical plate is stored as NULL). */
  it('prints a missing plate as a blank cell', () => {
    const [, cells] = buildMyJobsSheet([{ ...row, plate: null }], headers);
    expect(cells[1]).toBe('');
  });

  /* Nothing on this sheet may carry pay: it is the worker's own record of what
     they logged, but it is also a file that gets forwarded. */
  it('never emits the worker price', () => {
    expect(flat(buildMyJobsSheet([row], headers))).not.toContain('25');
  });

  it('is headers only when the filters select nothing', () => {
    expect(buildMyJobsSheet([], headers)).toEqual([headers]);
  });
});

describe('buildCustomerReport', () => {
  describe('total row', () => {
    const priced = resolveCustomerColumns({
      columns: [
        { key: 'date', visible: true },
        { key: 'client_unit_price', visible: true },
        { key: 'client_total_price', visible: true },
      ],
    });

    it('sums the total price under its column, labelled in the first column', () => {
      const rows = buildCustomerReport(
        [job({ client_total_price: 100 }), job({ client_total_price: 50.5 })],
        priced,
        'en-GB',
        'en',
      );
      expect(rows).toHaveLength(4);
      expect(rows[3]).toEqual(['Total', '', 150.5]);
    });

    it('labels in Hebrew', () => {
      const rows = buildCustomerReport([job({ client_total_price: 10 })], priced, 'he-IL', 'he');
      expect(rows[2]).toEqual(['סה"כ', '', 10]);
    });

    it('adds in whole cents and counts an unpriced job as 0', () => {
      const rows = buildCustomerReport(
        [job({ client_total_price: 0.1 }), job({ client_total_price: 0.2 }), job({ client_total_price: null }), job()],
        priced,
        'en-GB',
        'en',
      );
      expect(rows[rows.length - 1][2]).toBe(0.3);
    });

    it('does not sum the unit price', () => {
      const rows = buildCustomerReport([job({ client_unit_price: 7, client_total_price: 7 })], priced, 'en-GB', 'en');
      expect(rows[2][1]).toBe('');
    });

    it('has no total row when the price column is not in the file', () => {
      const noPrice = resolveCustomerColumns({ columns: [{ key: 'date', visible: true }] });
      expect(buildCustomerReport([job({ client_total_price: 5 })], noPrice, 'en-GB', 'en')).toHaveLength(2);
    });

    it('puts the sum in the only column when the total price is first', () => {
      const only = resolveCustomerColumns({ columns: [{ key: 'client_total_price', visible: true }] });
      const rows = buildCustomerReport([job({ client_total_price: 9 })], only, 'en-GB', 'en');
      expect(rows[2]).toEqual([9]);
    });
  });

  it('emits only the visible columns, in configured order', () => {
    const columns = resolveCustomerColumns({
      columns: [
        { key: 'plate', visible: true },
        { key: 'date', visible: true },
        { key: 'vin', visible: false },
      ],
    });
    const [header, row] = buildCustomerReport([job()], columns, 'en-GB', 'en');
    expect(header).toEqual(['Vehicle registration number', 'Date']);
    expect(row[0]).toBe('12-345-67');
    expect(row).toHaveLength(2);
  });

  /*
   * The report goes to the importer. Since 0013 it may name who did the work,
   * but what the yard pays them is still not for anybody outside the building.
   */
  it('never emits the worker price, even if the config asks', () => {
    const columns = resolveCustomerColumns({
      columns: [
        { key: 'worker_price', visible: true },
        { key: 'date', visible: true },
      ],
    });
    const cells = flat(buildCustomerReport([job()], columns, 'en-GB', 'en'));
    expect(cells).not.toContain('25');
    expect(cells.some((c) => /price|pay/i.test(c))).toBe(false);
  });

  it('emits the worker name when the column is on', () => {
    const columns = resolveCustomerColumns({ columns: [{ key: 'worker', visible: true }] });
    const [header, row] = buildCustomerReport([job()], columns, 'en-GB', 'en');
    expect(header).toEqual(['Worker']);
    expect(row).toEqual(['Dana']);
  });

  it('writes a blank cell for a job with no worker', () => {
    const columns = resolveCustomerColumns({ columns: [{ key: 'worker', visible: true }] });
    const [, row] = buildCustomerReport([job({ worker: null })], columns, 'en-GB', 'en');
    expect(row).toEqual(['']);
  });

  it('writes a blank cell for a job with no plate', () => {
    const columns = resolveCustomerColumns({ columns: [{ key: 'plate', visible: true }] });
    const [, row] = buildCustomerReport([job({ plate: null })], columns, 'en-GB', 'en');
    expect(row).toEqual(['']);
  });

  it('produces a header-only sheet when nothing is visible', () => {
    const columns = resolveCustomerColumns({ columns: [] });
    const rows = buildCustomerReport([job(), job()], columns, 'en-GB', 'en');
    expect(rows[0]).toEqual([]);
    expect(rows).toHaveLength(3);
  });

  it('writes empty cells, not "null", for missing optional values', () => {
    const columns = resolveCustomerColumns({
      columns: [
        { key: 'brand', visible: true },
        { key: 'billing_code', visible: true },
        { key: 'catalog_number', visible: true },
      ],
    });
    const [, row] = buildCustomerReport(
      [job({ brand: null, billing_code: null, service: null })],
      columns,
      'en-GB',
      'en',
    );
    expect(row).toEqual(['', '', '']);
  });
});

describe('buildWorkerPaymentReport', () => {
  const wash = { name_en: 'Wash', catalog_number: 'SVC-001' };
  const polish = { name_en: 'Polish', catalog_number: 'SVC-002' };

  /** Dana's month: two washes at 25, one polish at 15.5. */
  const dana = [
    job({ worker: { name: 'Dana' }, service: wash, worker_price: 25, created_at: '2026-03-02T08:00:00.000Z' }),
    job({ worker: { name: 'Dana' }, service: polish, worker_price: 15.5, created_at: '2026-03-01T08:00:00.000Z' }),
    job({ worker: { name: 'Dana' }, service: wash, worker_price: 25, created_at: '2026-03-03T08:00:00.000Z' }),
  ];

  const build = (jobs: ExportJob[] = dana) => buildWorkerPaymentReport(jobs, 'Dana', 'en-GB', 'en');
  /** The summary row for a service (or the totals), by its label in column B. */
  const summaryFor = (rows: Cell[][], label: string) =>
    rows.find((r) => r[1] === label);

  it('lists the jobs oldest first, one row each', () => {
    const rows = build();
    const dates = rows.slice(1, 4).map((r) => r[0]);
    expect(dates).toEqual(['01/03/2026', '02/03/2026', '03/03/2026']);
  });

  it('keeps the columns that show how the pay was arrived at', () => {
    const rows = build();
    expect(rows[0]).toEqual(['Date', 'Site', 'Worker', 'Work performed', 'Vehicle registration number', 'VIN', 'Amount']);
    expect(rows[1]).toEqual(['01/03/2026', '', 'Dana', 'Polish', '12-345-67', 'WVWZZZ1JZXW000001', 15.5]);
  });

  it('counts the jobs done for each service', () => {
    const rows = build();
    expect(summaryFor(rows, 'Wash')?.[4]).toBe(2);
    expect(summaryFor(rows, 'Polish')?.[4]).toBe(1);
  });

  it('subtotals each service from the jobs actually listed', () => {
    const rows = build();
    expect(summaryFor(rows, 'Wash')?.[6]).toBe(50);
    expect(summaryFor(rows, 'Polish')?.[6]).toBe(15.5);
  });

  it('totals the job count and the amount owed', () => {
    const rows = build();
    expect(rows[rows.length - 1]).toEqual(['', 'Total', '', '', 3, '', 65.5]);
  });

  /* The subtotals and the total are three separate sums over the same rows.
     If they are computed in floating point they stop agreeing at the cent, and
     a payroll sheet that does not add up is one nobody signs. */
  it('adds up in whole cents, so the parts equal the whole', () => {
    const rows = build([
      job({ service: wash, worker_price: 0.1 }),
      job({ service: wash, worker_price: 0.2 }),
      job({ service: polish, worker_price: 0.1 }),
    ]);
    expect(summaryFor(rows, 'Wash')?.[6]).toBe(0.3);
    expect(rows[rows.length - 1][6]).toBe(0.4);
  });

  it('counts a job exactly once, in one service bucket', () => {
    const rows = build();
    const counts = ['Wash', 'Polish'].map((s) => Number(summaryFor(rows, s)![4]));
    expect(counts.reduce((a, b) => a + b, 0)).toBe(rows[rows.length - 1][4]);
  });

  it('keeps a job with no service rather than dropping its cost', () => {
    const rows = build([job({ service: null, worker_price: 12 })]);
    expect(summaryFor(rows, '—')).toEqual(['', '—', '', '', 1, '', 12]);
    expect(rows[rows.length - 1]).toEqual(['', 'Total', '', '', 1, '', 12]);
  });

  it('prints the VIN next to the plate, so each paid job matches its car', () => {
    const rows = build([job({ plate: '12-345-67', vin: 'WVWZZZ1JZXW000001', worker_price: 20 })]);
    expect(rows[0][5]).toBe('VIN');
    expect(rows[1].slice(4)).toEqual(['12-345-67', 'WVWZZZ1JZXW000001', 20]);
  });

  it('prints a blank VIN cell for a job with no VIN, and the amount stays put', () => {
    const rows = build([job({ vin: null, worker_price: 20 })]);
    expect(rows[1][5]).toBe('');
    expect(rows[1][6]).toBe(20);
    expect(rows[rows.length - 1][6]).toBe(20);
    expect(flat(rows)).not.toContain('null');
  });

  it('produces a header and an empty summary when the worker did nothing', () => {
    const rows = build([]);
    expect(rows[0]).toEqual(['Date', 'Site', 'Worker', 'Work performed', 'Vehicle registration number', 'VIN', 'Amount']);
    expect(rows[rows.length - 1]).toEqual(['', 'Total', '', '', 0, '', 0]);
  });

  it('falls back to the selected worker when the job carries no worker record', () => {
    const rows = build([job({ worker: null, worker_price: 12 })]);
    expect(rows[1][2]).toBe('Dana');
    expect(rows[rows.length - 1][6]).toBe(12);
  });

  it('keeps amounts numeric so the sheet can be summed and formatted', () => {
    expect(typeof build([job({ worker_price: 25 })])[1][6]).toBe('number');
  });

  it('names the site each job was done at', () => {
    const rows = build([job({ site: { name: 'North yard' }, worker_price: 10 })]);
    expect(rows[1][1]).toBe('North yard');
  });
});

/*
 * The builders are pure, but the file is what the office opens. This is the
 * only place the real library runs: a grid of numbers that SheetJS writes as
 * text produces a payroll sheet whose column cannot be summed in Excel, and
 * nothing above would notice.
 */
describe('through SheetJS', () => {
  it('writes payment amounts as numeric cells, not text', async () => {
    const XLSX = await import('xlsx');
    const rows = buildWorkerPaymentReport(
      [job({ worker_price: 25 }), job({ worker_price: 15.5 })],
      'Dana',
      'en-GB',
      'en',
    );
    const sheet = XLSX.utils.aoa_to_sheet(rows);

    // Column G is Amount (F is VIN); row 2 is the first data row.
    expect(sheet.G2.t).toBe('n');
    expect(sheet.G2.v).toBe(25);
    expect(sheet.F2.v).toBe('WVWZZZ1JZXW000001');
  });

  it('round-trips the customer report back to the configured headers', async () => {
    const XLSX = await import('xlsx');
    const columns = resolveCustomerColumns({
      columns: [
        { key: 'plate', visible: true },
        { key: 'service', visible: true },
      ],
    });
    const sheet = XLSX.utils.aoa_to_sheet(buildCustomerReport([job()], columns, 'en-GB', 'en'));
    const back = XLSX.utils.sheet_to_json<Record<string, string>>(sheet);

    expect(Object.keys(back[0])).toEqual(['Vehicle registration number', 'Work performed']);
    expect(back[0]['Vehicle registration number']).toBe('12-345-67');
  });
});

/* ------------------------------------------------------ Hebrew and prices */

describe('Hebrew exports', () => {
  const allColumns = resolveCustomerColumns({
    columns: CUSTOMER_COLUMNS.map((key) => ({ key, visible: true })),
  });
  const priced = job({
    site: { name: 'Haifa' },
    service: { name_en: 'Full detail', name_he: 'פירוט מלא', catalog_number: 'SVC-001' },
    client_unit_price: 12.5,
    client_total_price: 50,
  });
  const ctx = { role: 'carasso' as const, hideWorkerNames: false, hideClientPrices: false, multiSite: true };
  const he = (jobs: ExportJob[], c = allColumns) =>
    buildCustomerReport(jobs, availableColumns(c, ctx), exportLocale('he'), 'he');

  it('uses the agreed Hebrew customer-report headers, in layout order', () => {
    expect(he([priced])[0]).toEqual([
      'תאריך', 'אתר', 'יצרן', 'רישוי', 'שלדה', 'שירות', 'מק"ט', 'מספר הזמנה', 'עובד',
      'מחיר לחלק (₪)', 'מחיר כולל (₪)', 'הערת עובד',
    ]);
  });

  it('uses the agreed English headers, including the shekel columns', () => {
    const [header] = buildCustomerReport([priced], availableColumns(allColumns, ctx), 'en-GB', 'en');
    expect(header).toEqual([
      'Date', 'Site', 'Vehicle brand', 'Vehicle registration number', 'VIN', 'Work performed',
      'Catalog number', 'Customer billing code', 'Worker', 'Client unit price (₪)', 'Client total price (₪)',
      'Worker note',
    ]);
  });

  it('prints the Hebrew service name, falling back to English when it is empty', () => {
    const cols = resolveCustomerColumns({ columns: [{ key: 'service', visible: true }] });
    expect(he([priced], cols)[1]).toEqual(['פירוט מלא']);
    const noHe = job({ service: { name_en: 'Polish', name_he: '', catalog_number: 'X' } });
    expect(he([noHe], cols)[1]).toEqual(['Polish']);
    const nullHe = job({ service: { name_en: 'Polish', name_he: null, catalog_number: 'X' } });
    expect(he([nullHe], cols)[1]).toEqual(['Polish']);
  });

  it('keeps English service names in an English file even when a Hebrew name exists', () => {
    const cols = resolveCustomerColumns({ columns: [{ key: 'service', visible: true }] });
    expect(buildCustomerReport([priced], cols, 'en-GB', 'en')[1]).toEqual(['Full detail']);
  });

  it('writes client prices as numbers and the site name', () => {
    const [, row] = he([priced]);
    expect(row.slice(9, 11)).toEqual([12.5, 50]);
    expect(row[1]).toBe('Haifa');
  });

  it('leaves unpriced jobs blank rather than 0 or "null"', () => {
    const [, row] = he([job({ client_unit_price: null })]);
    expect(row.slice(9, 11)).toEqual(['', '']);
  });

  it('formats dates for the file language', () => {
    expect(exportLocale('he')).toBe('he-IL');
    expect(exportLocale('en')).toBe('en-GB');
  });

  it('translates the payment sheet, its summary and its total', () => {
    const rows = buildWorkerPaymentReport(
      [job({ service: { name_en: 'Wash', name_he: 'שטיפה', catalog_number: 'S' }, worker_price: 10 })],
      'Dana',
      'he-IL',
      'he',
    );
    expect(rows[0]).toEqual(['תאריך', 'אתר', 'עובד', 'שירות', 'רישוי', 'שלדה', 'סכום']);
    expect(rows[1][3]).toBe('שטיפה');
    expect(rows.find((r) => r[0] === 'סיכום')).toBeTruthy();
    expect(rows.find((r) => r[1] === 'שירות')?.slice(2)).toEqual(['', '', 'עבודות', '', 'סכום']);
    expect(rows[rows.length - 1]).toEqual(['', 'סה"כ', '', '', 1, '', 10]);
  });

  it('translates the stats sheet', () => {
    const rows = [
      { day: '2026-03-01', site: 'Haifa', worker: 'Dana', catalog_number: 'S', service: { name_en: 'Wash', name_he: 'שטיפה' }, job_count: 3 },
    ];
    expect(buildStatsSheet(rows, 'he')).toEqual([
      ['תאריך', 'אתר', 'עובד', 'מק"ט', 'שירות', 'מספר עבודות'],
      ['2026-03-01', 'Haifa', 'Dana', 'S', 'שטיפה', 3],
    ]);
    expect(buildStatsSheet(rows, 'en')[0]).toEqual(['Date', 'Site', 'Worker', 'Catalog number', 'Service', 'Jobs']);
  });
});

describe('who may export what', () => {
  const all = resolveCustomerColumns({ columns: CUSTOMER_COLUMNS.map((key) => ({ key, visible: true })) });
  const priced = job({ client_unit_price: 12.5, client_total_price: 50 });
  const sheet = (role: 'manager' | 'admin' | 'carasso', hide = false, hidePrices = false) =>
    buildCustomerReport(
      [priced],
      availableColumns(all, { role, hideWorkerNames: hide, hideClientPrices: hidePrices, multiSite: false }),
      'en-GB',
      'en',
    );

  it('a manager file carries no client price column or value, even if the job row did', () => {
    const rows = sheet('manager');
    expect(rows[0].some((h) => /Client/.test(String(h)))).toBe(false);
    expect(flat(rows)).not.toContain('12.5');
    expect(flat(rows)).not.toContain('50');
  });

  it('an admin file carries them', () => {
    expect(sheet('admin')[0]).toEqual(expect.arrayContaining(['Client unit price (₪)', 'Client total price (₪)']));
  });

  it('a Carasso file has no client price column or value while prices are hidden; an admin file still does', () => {
    const rows = sheet('carasso', false, true);
    expect(rows[0].some((h) => /Client/.test(String(h)))).toBe(false);
    expect(flat(rows)).not.toContain('12.5');
    expect(flat(rows)).not.toContain('50');
    expect(sheet('carasso')[0]).toContain('Client total price (₪)');
    expect(sheet('admin', false, true)[0]).toContain('Client total price (₪)');
  });

  it('a layout of only price columns leaves a hidden Carasso nothing to export, without crashing', () => {
    const onlyPrices = resolveCustomerColumns({
      columns: CUSTOMER_COLUMNS.map((key) => ({ key, visible: key === 'client_unit_price' || key === 'client_total_price' })),
    });
    const cols = availableColumns(onlyPrices, { role: 'carasso', hideWorkerNames: false, hideClientPrices: true, multiSite: false });
    // Export.tsx disables the button on zero visible columns.
    expect(cols.filter((c) => c.visible)).toHaveLength(0);
    const rows = buildCustomerReport([priced], cols, 'en-GB', 'en');
    expect(rows).toEqual([[], []]);
  });

  it('a Carasso file has no Worker column while names are hidden', () => {
    expect(sheet('carasso', true)[0]).not.toContain('Worker');
    expect(flat(sheet('carasso', true))).not.toContain('Dana');
    expect(sheet('carasso', false)[0]).toContain('Worker');
  });

  it('worker pay is never in any customer file', () => {
    for (const role of ['manager', 'admin', 'carasso'] as const) {
      expect(flat(sheet(role))).not.toContain('25');
    }
  });
});

/* ------------------------------------------------- several services (0033) */

describe('a job with several services', () => {
  const wash = { name_en: 'Wash', name_he: 'שטיפה', catalog_number: 'SVC-001' };
  const polish = { name_en: 'Polish', name_he: null, catalog_number: 'SVC-002' };

  describe('customer report', () => {
    const cols = resolveCustomerColumns({
      columns: [
        { key: 'plate', visible: true },
        { key: 'service', visible: true },
        { key: 'catalog_number', visible: true },
      ],
    });
    const lines = [wash, polish];

    it('grouped: one row per job, names and catalog numbers joined', () => {
      const rows = buildCustomerReport([job({ service: exportService(lines) })], cols, 'en-GB', 'en');
      expect(rows.slice(1)).toEqual([['12-345-67', 'Wash, Polish', 'SVC-001, SVC-002']]);
    });

    it('grouped Hebrew: each name falls back to English on its own', () => {
      const [, row] = buildCustomerReport([job({ service: exportService(lines) })], cols, 'he-IL', 'he');
      expect(row[1]).toBe('שטיפה, Polish');
    });

    it('separate: one row per service', () => {
      const expanded = expandJobRows(job({ services: lines.map((l) => ({ ...l, amount: 0 })) })).map((r) => ({
        ...r,
        service: exportService(r.services),
      }));
      const rows = buildCustomerReport(expanded, cols, 'en-GB', 'en');
      expect(rows.slice(1)).toEqual([
        ['12-345-67', 'Wash', 'SVC-001'],
        ['12-345-67', 'Polish', 'SVC-002'],
      ]);
    });

    it('a job with no services prints blank cells', () => {
      expect(exportService([])).toBeNull();
    });
  });

  describe('payment sheet', () => {
    /* A 100.00 job (wash 60 + polish 40) split three ways; this is the co-worker's
       sheet, so each line carries the co-worker share Postgres allocated (0033). */
    const shared = job({
      created_at: '2026-03-02T08:00:00.000Z',
      worker_price: 33.33,
      services: [
        { ...wash, amount: 19.99 },
        { ...polish, amount: 13.34 },
      ],
    });
    const single = job({ created_at: '2026-03-03T08:00:00.000Z', worker_price: 25, services: [{ ...wash, amount: 25 }] });
    const legacy = job({ created_at: '2026-03-01T08:00:00.000Z', service: null, services: [], worker_price: 12 });
    const jobs = [shared, single, legacy];
    const summaryFor = (rows: Cell[][], label: string) => rows.find((r) => r[1] === label);
    const summaryRows = (rows: Cell[][]) => rows.slice(rows.findIndex((r) => r[0] === 'Summary') + 2, -1);
    const sum = (cells: Cell[]) => Math.round(cells.reduce<number>((a, c) => a + Number(c), 0) * 100) / 100;

    it.each(['grouped', 'separate'] as const)('%s: the jobs, the summary and the total agree to the cent', (mode) => {
      const rows = buildWorkerPaymentReport(jobs, 'Avi', 'en-GB', 'en', mode);
      const dataRows = rows.slice(1, rows.indexOf(rows.find((r) => r.length === 0)!));
      const total = rows[rows.length - 1];
      expect(total).toEqual(['', 'Total', '', '', 3, '', 70.33]);
      expect(sum(dataRows.map((r) => r[6]))).toBe(70.33);
      expect(sum(summaryRows(rows).map((r) => r[6]))).toBe(70.33);
    });

    it('grouped: one row per job with its services joined and its whole amount', () => {
      const rows = buildWorkerPaymentReport(jobs, 'Avi', 'en-GB', 'en', 'grouped');
      expect(rows.slice(1, 4).map((r) => [r[3], r[6]])).toEqual([
        ['', 12],
        ['Wash, Polish', 33.33],
        ['Wash', 25],
      ]);
    });

    it('separate: one row per service with that line amount', () => {
      const rows = buildWorkerPaymentReport(jobs, 'Avi', 'en-GB', 'en', 'separate');
      expect(rows.slice(1, 5).map((r) => [r[3], r[6]])).toEqual([
        ['', 12],
        ['Wash', 19.99],
        ['Polish', 13.34],
        ['Wash', 25],
      ]);
    });

    /* Counted per service, so the service counts (2 + 1 + 1) exceed the 3 jobs. */
    it.each(['grouped', 'separate'] as const)('%s: the summary is per service from the line amounts', (mode) => {
      const rows = buildWorkerPaymentReport(jobs, 'Avi', 'en-GB', 'en', mode);
      expect(summaryFor(rows, 'Wash')?.slice(4)).toEqual([2, '', 44.99]);
      expect(summaryFor(rows, 'Polish')?.slice(4)).toEqual([1, '', 13.34]);
      expect(summaryFor(rows, '—')?.slice(4)).toEqual([1, '', 12]);
    });

    it('defaults to grouped', () => {
      expect(buildWorkerPaymentReport(jobs, 'Avi', 'en-GB', 'en')).toEqual(
        buildWorkerPaymentReport(jobs, 'Avi', 'en-GB', 'en', 'grouped'),
      );
    });
  });
});

describe('exportService — Hebrew fallback and rounding (0033 QA)', () => {
  it('an all-English job prints English in the Hebrew cell, and a blank Hebrew name falls back too', () => {
    expect(exportService([{ name_en: 'Wash', name_he: null, catalog_number: 'A' }, { name_en: 'Wax', name_he: '', catalog_number: 'B' }])).toEqual({
      name_en: 'Wash, Wax',
      name_he: 'Wash, Wax',
      catalog_number: 'A, B',
    });
    expect(exportService(null)).toBeNull();
    expect(exportService(undefined)).toBeNull();
  });

  it('grouped payment row sums line amounts in cents (0.1 + 0.2 is 0.3)', () => {
    const j = job({ worker_price: 0.3, services: [
      { name_en: 'A', catalog_number: 'A', amount: 0.1 },
      { name_en: 'B', catalog_number: 'B', amount: 0.2 },
    ] });
    const rows = buildWorkerPaymentReport([j], 'Avi', 'en-GB', 'en', 'grouped');
    expect(rows[1][6]).toBe(0.3);
    expect(rows[rows.length - 1][6]).toBe(0.3);
  });
});

/* A job may have no VIN where its site allows it (0042): the customer report prints a blank cell, never "null". */
describe('buildCustomerReport — a job with no VIN (0042)', () => {
  it('prints a blank VIN cell next to the plate', () => {
    const cols = resolveCustomerColumns({
      columns: [
        { key: 'plate', visible: true },
        { key: 'vin', visible: true },
      ],
    });
    const rows = buildCustomerReport([job({ vin: null })], cols, 'en-GB', 'en');
    expect(rows[1]).toEqual(['12-345-67', '']);
    expect(flat(rows)).not.toContain('null');
  });
});
