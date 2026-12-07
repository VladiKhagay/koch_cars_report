import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SAVE_DELAY_MS, createMealSaveQueue, type MealCountWrite, type MealSaveResult } from './mealSaveQueue';

type Reply = { error: { code?: string } | null };

/** An upsert whose calls stay open until the test settles them, in any order. */
function deferredUpsert() {
  const calls: { write: MealCountWrite; resolve: (r: Reply) => void; reject: (e: unknown) => void }[] = [];
  const upsert = vi.fn(
    (write: MealCountWrite) =>
      new Promise<Reply>((resolve, reject) => {
        calls.push({ write, resolve, reject });
      }),
  );
  return { upsert, calls };
}

const M = '2026-12-01';

function setup() {
  const { upsert, calls } = deferredUpsert();
  const results: MealSaveResult[] = [];
  const q = createMealSaveQueue(upsert, (r) => results.push(r));
  return { q, upsert, calls, results };
}

describe('createMealSaveQueue', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('coalesces a run of taps into one write of the last value, after the debounce', async () => {
    const { q, upsert, calls, results } = setup();
    q.set('a', M, 1);
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS - 1);
    q.set('a', M, 2);
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS - 1);
    q.set('a', M, 3);
    expect(upsert).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    expect(upsert).toHaveBeenCalledTimes(1);
    expect(calls[0].write).toEqual({ rosterId: 'a', month: M, count: 3 });
    calls[0].resolve({ error: null });
    await vi.advanceTimersByTimeAsync(0);
    expect(results).toEqual([{ rosterId: 'a', month: M, count: 3, ok: true, code: undefined }]);
    expect(q.firstError()).toBeNull();
  });

  it('debounces per key: another name does not delay or swallow this one', async () => {
    const { q, calls } = setup();
    q.set('a', M, 1);
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS - 100);
    q.set('b', M, 5);
    await vi.advanceTimersByTimeAsync(100);
    expect(calls.map((c) => c.write.rosterId)).toEqual(['a']);
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    expect(calls.map((c) => c.write.rosterId)).toEqual(['a', 'b']);
  });

  it('an older write failing while a newer one is in flight: no revert, no banner once the newer succeeds', async () => {
    const { q, calls, results } = setup();
    q.confirm('a', M, 2);
    q.set('a', M, 3);
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    q.set('a', M, 3); // same value again, tapped while the first is in flight
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    // Chained: the second waits for the first.
    expect(calls).toHaveLength(1);
    calls[0].resolve({ error: { code: '08000' } });
    await vi.advanceTimersByTimeAsync(0);
    expect(results).toEqual([]);
    expect(q.firstError()).toBeNull();
    expect(calls).toHaveLength(2);
    calls[1].resolve({ error: null });
    await vi.advanceTimersByTimeAsync(0);
    expect(results).toEqual([{ rosterId: 'a', month: M, count: 3, ok: true, code: undefined }]);
    expect(q.firstError()).toBeNull();
  });

  it('the latest write failing reverts to the last confirmed value and raises the error', async () => {
    const { q, calls, results } = setup();
    q.confirm('a', M, 2);
    q.set('a', M, 5);
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    calls[0].resolve({ error: { code: '22023' } });
    await vi.advanceTimersByTimeAsync(0);
    expect(results).toEqual([{ rosterId: 'a', month: M, count: 2, ok: false, code: '22023' }]);
    expect(q.firstError()).toEqual({ rosterId: 'a', month: M, code: '22023' });
  });

  it('reverts to a value an earlier write already landed, not the one loaded', async () => {
    const { q, calls, results } = setup();
    q.confirm('a', M, 1);
    q.set('a', M, 2);
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    q.set('a', M, 3);
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    calls[0].resolve({ error: null });
    await vi.advanceTimersByTimeAsync(0);
    calls[1].reject(new Error('offline'));
    await vi.advanceTimersByTimeAsync(0);
    expect(results).toEqual([{ rosterId: 'a', month: M, count: 2, ok: false, code: undefined }]);
  });

  it('a later success on the same key clears its error; a new tap clears it too', async () => {
    const { q, calls } = setup();
    q.set('a', M, 1);
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    calls[0].resolve({ error: {} });
    await vi.advanceTimersByTimeAsync(0);
    expect(q.firstError()).not.toBeNull();
    q.set('a', M, 1);
    expect(q.firstError()).toBeNull();
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    calls[1].resolve({ error: null });
    await vi.advanceTimersByTimeAsync(0);
    expect(q.firstError()).toBeNull();
  });

  it('flushAll sends pending writes at once and reports a refusal', async () => {
    const { q, upsert, calls } = setup();
    q.set('a', M, 1);
    q.set('b', M, 2);
    const done = q.flushAll();
    expect(upsert).not.toHaveBeenCalled(); // chained behind a resolved promise: next microtask
    await vi.advanceTimersByTimeAsync(0);
    expect(calls.map((c) => c.write.count)).toEqual([1, 2]);
    calls[0].resolve({ error: null });
    calls[1].resolve({ error: { code: '42501' } });
    await expect(done).resolves.toBe(false);
    // The debounce timers were cancelled: nothing is sent twice.
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS * 2);
    expect(upsert).toHaveBeenCalledTimes(2);
  });

  it('flushAll waits for writes already in flight and is true when all land', async () => {
    const { q, calls } = setup();
    q.set('a', M, 1);
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    let settled = false;
    const done = q.flushAll().then((ok) => {
      settled = true;
      return ok;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);
    calls[0].resolve({ error: null });
    await expect(done).resolves.toBe(true);
    await expect(q.flushAll()).resolves.toBe(true); // nothing left
  });

  it('sends one key\'s writes one at a time, in tap order', async () => {
    const { q, calls } = setup();
    q.set('a', M, 1);
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    q.set('a', M, 2);
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    q.set('a', M, 3);
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    expect(calls.map((c) => c.write.count)).toEqual([1]);
    calls[0].resolve({ error: null });
    await vi.advanceTimersByTimeAsync(0);
    expect(calls.map((c) => c.write.count)).toEqual([1, 2]);
    calls[1].resolve({ error: null });
    await vi.advanceTimersByTimeAsync(0);
    expect(calls.map((c) => c.write.count)).toEqual([1, 2, 3]);
  });

  it('months are separate keys', async () => {
    const { q, calls } = setup();
    q.set('a', M, 1);
    q.set('a', '2026-11-01', 4);
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    expect(calls.map((c) => c.write)).toEqual([
      { rosterId: 'a', month: M, count: 1 },
      { rosterId: 'a', month: '2026-11-01', count: 4 },
    ]);
  });

  it('confirm clears that key\'s error (the screen now shows the DB value)', async () => {
    const { q, calls } = setup();
    q.set('a', M, 1);
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    calls[0].resolve({ error: {} });
    await vi.advanceTimersByTimeAsync(0);
    expect(q.firstError()).not.toBeNull();
    q.confirm('a', M, 4);
    expect(q.firstError()).toBeNull();
  });

  it('clearMonth clears the errors of the given names in that month only', async () => {
    const { q, calls } = setup();
    q.set('a', M, 1);
    q.set('b', '2026-11-01', 2);
    q.set('other-site', M, 3);
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    calls.forEach((c) => c.resolve({ error: {} }));
    await vi.advanceTimersByTimeAsync(0);
    q.clearMonth(M, ['a', 'b']);
    // b's November error and another site's name (not in the loaded roster) stay.
    expect(q.firstError()).toEqual({ rosterId: 'b', month: '2026-11-01', code: undefined });
    q.clearMonth('2026-11-01', ['a', 'b']);
    expect(q.firstError()).toEqual({ rosterId: 'other-site', month: M, code: undefined });
    q.clearMonth(M, ['other-site']);
    expect(q.firstError()).toBeNull();

  });

  it('a throwing onResult does not reject flushAll or break the chain', async () => {
    const { upsert, calls } = deferredUpsert();
    const q = createMealSaveQueue(upsert, () => {
      throw new Error('listener');
    });
    q.set('a', M, 1);
    const done = q.flushAll();
    await vi.advanceTimersByTimeAsync(0);
    calls[0].resolve({ error: null });
    await expect(done).resolves.toBe(true);
    q.set('a', M, 2);
    const again = q.flushAll();
    await vi.advanceTimersByTimeAsync(0);
    calls[1].resolve({ error: { code: '42501' } });
    await expect(again).resolves.toBe(false);
  });
});
