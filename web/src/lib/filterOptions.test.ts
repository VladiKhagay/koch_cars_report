import { beforeEach, describe, expect, it, vi } from 'vitest';

/* The All jobs worker filter's two option lists: what they ask the database for. */
let calls: unknown[][] = [];
let answer: { data: unknown[] | null; error: unknown } = { data: [], error: null };

vi.mock('./supabase', () => ({
  supabase: {
    from: (table: string) => {
      calls.push(['from', table]);
      const q: Record<string, unknown> = { then: (ok: (v: unknown) => unknown) => Promise.resolve(answer).then(ok) };
      for (const m of ['select', 'order', 'or', 'eq', 'is', 'not', 'limit'])
        q[m] = (...args: unknown[]) => {
          calls.push([m, ...args]);
          return q;
        };
      return q;
    },
  },
}));

const { fetchFilterWorkers, fetchWorkerLabels } = await import('./jobs');

const SITE = '0b6f3c1e-8a2d-4e5f-9a1b-2c3d4e5f6a7b';

beforeEach(() => {
  calls = [];
  answer = { data: [], error: null };
});

describe('fetchFilterWorkers', () => {
  it("lists a site's people and every admin", async () => {
    await fetchFilterWorkers(SITE);
    expect(calls).toContainEqual(['or', `site_id.eq.${SITE},role.eq.admin`]);
  });

  it('asks nothing for a site id that is not a UUID', async () => {
    expect(await fetchFilterWorkers('x,role.eq.worker')).toBeNull();
    expect(calls).toEqual([]);
  });

  it('lists everyone for all sites, and null on a failed read', async () => {
    await fetchFilterWorkers(null);
    expect(calls.map((c) => c[0])).not.toContain('or');
    answer = { data: null, error: { message: 'x' } };
    expect(await fetchFilterWorkers(null)).toBeNull();
  });
});

describe('fetchWorkerLabels', () => {
  it("lists each typed name on the site's live jobs once, sorted", async () => {
    answer = { data: [{ worker_label: 'Moshe' }, { worker_label: 'Avi' }, { worker_label: 'Moshe' }], error: null };
    expect(await fetchWorkerLabels('s1')).toEqual(['Avi', 'Moshe']);
    expect(calls).toContainEqual(['is', 'deleted_at', null]);
    expect(calls).toContainEqual(['not', 'worker_label', 'is', null]);
    expect(calls).toContainEqual(['eq', 'site_id', 's1']);
  });

  it('covers every site when none is picked, and null on a failed read', async () => {
    await fetchWorkerLabels(null);
    expect(calls.map((c) => c[0])).not.toContain('eq');
    answer = { data: null, error: { message: 'x' } };
    expect(await fetchWorkerLabels(null)).toBeNull();
  });
});
