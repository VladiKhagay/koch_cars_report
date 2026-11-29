import { afterEach, describe, expect, it, vi } from 'vitest';
import { cached, clearLookupCache } from './lookupCache';

afterEach(() => {
  clearLookupCache();
  vi.useRealTimers();
});

describe('cached', () => {
  it('loads once per user and key', async () => {
    const load = vi.fn(async () => ['a']);
    expect(await cached('u1', 'k', load)).toEqual(['a']);
    expect(await cached('u1', 'k', load)).toEqual(['a']);
    expect(load).toHaveBeenCalledTimes(1);
    await cached('u1', 'other', load);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('drops everything when the user changes', async () => {
    const load = vi.fn(async () => ['a']);
    await cached('u1', 'k', load);
    await cached('u2', 'k', load);
    await cached('u1', 'k', load);
    expect(load).toHaveBeenCalledTimes(3);
  });

  it('never caches a failure (null or thrown)', async () => {
    const nulls = vi.fn(async () => null);
    expect(await cached('u1', 'n', nulls)).toBeNull();
    await cached('u1', 'n', nulls);
    expect(nulls).toHaveBeenCalledTimes(2);

    const throws = vi.fn(async (): Promise<string[]> => {
      throw new Error('down');
    });
    expect(await cached('u1', 't', throws)).toBeNull();
    await cached('u1', 't', throws);
    expect(throws).toHaveBeenCalledTimes(2);
  });

  it('expires after five minutes', async () => {
    vi.useFakeTimers();
    const load = vi.fn(async () => ['a']);
    await cached('u1', 'k', load);
    vi.advanceTimersByTime(4 * 60_000);
    await cached('u1', 'k', load);
    expect(load).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(60_000);
    await cached('u1', 'k', load);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('clearLookupCache forgets everything', async () => {
    const load = vi.fn(async () => ['a']);
    await cached('u1', 'k', load);
    clearLookupCache();
    await cached('u1', 'k', load);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('concurrent callers share one load and one promise', async () => {
    const load = vi.fn(async () => ['a']);
    const a = cached('u1', 'k', load);
    const b = cached('u1', 'k', load);
    expect(b).toBe(a);
    expect(await Promise.all([a, b])).toEqual([['a'], ['a']]);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('concurrent callers of a failing load all get null, and the next call retries', async () => {
    const load = vi.fn(async () => null);
    expect(await Promise.all([cached('u1', 'k', load), cached('u1', 'k', load)])).toEqual([null, null]);
    expect(load).toHaveBeenCalledTimes(1);
    await cached('u1', 'k', load);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('a user switch mid-flight never hands one user the other user\'s result', async () => {
    const d1 = deferred<string[] | null>();
    const u1 = cached('u1', 'k', () => d1.promise);
    const u2load = vi.fn(async () => ['u2']);
    const u2 = cached('u2', 'k', u2load);
    expect(u2).not.toBe(u1);
    d1.resolve(['u1']);
    expect(await u1).toEqual(['u1']);
    expect(await u2).toEqual(['u2']);
    expect(await cached('u2', 'k', u2load)).toEqual(['u2']);
    expect(u2load).toHaveBeenCalledTimes(1);
  });

  it("a stale failure from the previous user does not evict the new user's entry", async () => {
    const d1 = deferred<string[] | null>();
    void cached('u1', 'k', () => d1.promise);
    const u2load = vi.fn(async () => ['u2']);
    await cached('u2', 'k', u2load);
    d1.resolve(null);
    await d1.promise;
    await Promise.resolve();
    await cached('u2', 'k', u2load);
    expect(u2load).toHaveBeenCalledTimes(1);
  });

  it('a stale in-flight failure after TTL does not evict the fresh entry', async () => {
    vi.useFakeTimers();
    const d = deferred<string[] | null>();
    const slow = cached('u1', 'k', () => d.promise);
    vi.advanceTimersByTime(5 * 60_000);
    const fresh = vi.fn(async () => ['new']);
    expect(await cached('u1', 'k', fresh)).toEqual(['new']);
    d.reject(new Error('late'));
    expect(await slow).toBeNull();
    expect(await cached('u1', 'k', fresh)).toEqual(['new']);
    expect(fresh).toHaveBeenCalledTimes(1);
  });

  it('TTL boundary: a hit at 4:59.999, a miss at exactly 5:00', async () => {
    vi.useFakeTimers();
    const load = vi.fn(async () => ['a']);
    await cached('u1', 'k', load);
    vi.advanceTimersByTime(5 * 60_000 - 1);
    await cached('u1', 'k', load);
    expect(load).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    await cached('u1', 'k', load);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('a load that throws synchronously resolves to null instead of throwing', async () => {
    const load = vi.fn((): Promise<string[] | null> => {
      throw new Error('sync');
    });
    await expect(cached('u1', 'k', load)).resolves.toBeNull();
  });

  it('an empty list is a result, not a failure: it is cached', async () => {
    const load = vi.fn(async () => [] as string[]);
    expect(await cached('u1', 'k', load)).toEqual([]);
    await cached('u1', 'k', load);
    expect(load).toHaveBeenCalledTimes(1);
  });
});

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

