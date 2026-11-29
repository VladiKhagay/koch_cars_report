import { describe, expect, it } from 'vitest';
import { parseEntry, pendingTop, scrollStorageKey } from './useMainScroll';

describe('scroll restore storage', () => {
  it('keys by path', () => {
    expect(scrollStorageKey('/jobs')).toBe('scroll:/jobs');
  });

  it('parses a well-formed entry', () => {
    expect(parseEntry(JSON.stringify({ key: 'abc', top: 120 }))).toEqual({ key: 'abc', top: 120 });
  });

  it('reads anything malformed as no entry', () => {
    for (const raw of [null, '', '{', 'null', '42', '[]', '{"key":"a"}', '{"top":1}', '{"key":1,"top":1}', '{"key":"a","top":"1"}'])
      expect(parseEntry(raw)).toBeNull();
  });

  it('restores only for the same history entry', () => {
    expect(pendingTop({ key: 'abc', top: 300 }, 'abc')).toBe(300);
    expect(pendingTop({ key: 'abc', top: 300 }, 'xyz')).toBeNull();
    expect(pendingTop(null, 'abc')).toBeNull();
  });
});
