import { describe, expect, it } from 'vitest';

// Invisible/format characters must be written as \uXXXX escapes in SQL, never raw:
// editors strip them silently and verify scripts can't match them (0044 lesson).
const sqlFiles = import.meta.glob('../../../supabase/**/*.sql', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;
const isInvisible = (c: number) =>
  c === 0xa0 ||
  c === 0xad ||
  c === 0xfeff ||
  (c >= 0x200b && c <= 0x200f) ||
  (c >= 0x2028 && c <= 0x202f) ||
  (c >= 0x2060 && c <= 0x2069);
// Already applied in prod with raw characters; migrations are never edited once applied.
const GRANDFATHERED = new Set(['0043_guard_site_move.sql']);

describe('supabase SQL files', () => {
  it('are found', () => {
    expect(Object.keys(sqlFiles).length).toBeGreaterThan(40);
  });

  it('contain no raw invisible characters', () => {
    const offenders = Object.entries(sqlFiles)
      .filter(([path]) => !GRANDFATHERED.has(path.split('/').pop()!))
      .flatMap(([path, sql]) =>
        sql
          .split('\n')
          .flatMap((line, i) =>
            [...line].some((ch) => isInvisible(ch.codePointAt(0)!))
              ? [`${path}:${i + 1}`]
              : [],
          ),
      );
    expect(offenders).toEqual([]);
  });
});
