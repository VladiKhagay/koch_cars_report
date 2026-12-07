/**
 * The Meals screen's count save queue (0044), kept free of React so its
 * ordering rules are testable. Per name+month ("key"): taps are debounced into
 * one write, writes go out one after another in tap order, and only the
 * latest write for a key decides what the screen shows and whether it is in
 * error. An earlier write failing while a newer one is queued or in flight is
 * ignored: the newer one decides.
 */

/** How long a count sits still before it is written: a run of + taps is one request. */
export const SAVE_DELAY_MS = 700;

export interface MealCountWrite {
  rosterId: string;
  /** `yyyy-mm-01`. */
  month: string;
  count: number;
}

/** What the upsert hands back; a thrown/rejected call counts as an error with no code. */
export type MealUpsert = (write: MealCountWrite) => PromiseLike<{ error: { code?: string } | null }>;

/**
 * The latest write for a key settled. `ok` false: `count` is the last value the
 * database confirmed (0 if none), which the screen shows again.
 */
export interface MealSaveResult extends MealCountWrite {
  ok: boolean;
  code?: string;
}

export interface MealCountError {
  rosterId: string;
  month: string;
  code?: string;
}

interface KeyState {
  /** Bumped on every set(): the latest write is the one with this number. */
  seq: number;
  pending?: { count: number; seq: number };
  timer?: ReturnType<typeof setTimeout>;
  /** Tail of this key's write chain. */
  chain?: Promise<boolean>;
  /** Last count the database confirmed. */
  server?: number;
  error?: { code?: string };
}

export function createMealSaveQueue(upsert: MealUpsert, onResult: (r: MealSaveResult) => void, delayMs = SAVE_DELAY_MS) {
  const keys = new Map<string, KeyState>();
  const keyOf = (rosterId: string, month: string) => `${rosterId}|${month}`;
  const stateOf = (key: string) => {
    let s = keys.get(key);
    if (!s) keys.set(key, (s = { seq: 0 }));
    return s;
  };

  function send(key: string): Promise<boolean> {
    const s = stateOf(key);
    clearTimeout(s.timer);
    s.timer = undefined;
    const p = s.pending;
    if (!p) return s.chain ?? Promise.resolve(true);
    s.pending = undefined;
    const [rosterId, month] = key.split('|');

    const next = (s.chain ?? Promise.resolve(true)).then(async () => {
      // ponytail: last-write-wins across devices; atomic increment RPC if two editors collide
      let error: { code?: string } | null;
      try {
        ({ error } = await upsert({ rosterId, month, count: p.count }));
      } catch {
        error = {};
      }
      const latest = p.seq === s.seq && !s.pending;
      // Writes for a key land in order, so a success is what the database holds now.
      if (!error) s.server = p.count;
      if (latest) {
        s.error = error ? { code: error.code } : undefined;
        const count = error ? (s.server ?? 0) : p.count;
        try {
          onResult({ rosterId, month, count, ok: !error, code: error?.code });
        } catch {
          // A broken listener must not reject flushAll or the chain behind it.
        }
      }
      return !error;
    });
    s.chain = next;
    void next.finally(() => {
      if (s.chain === next) s.chain = undefined;
    });
    return next;
  }

  return {
    /** Queue a count; it is written once it sits still for `delayMs`. */
    set(rosterId: string, month: string, count: number) {
      const key = keyOf(rosterId, month);
      const s = stateOf(key);
      s.seq += 1;
      s.pending = { count, seq: s.seq };
      s.error = undefined;
      clearTimeout(s.timer);
      s.timer = setTimeout(() => void send(key), delayMs);
    },

    /** A count read from the database: what a later failed write reverts to. */
    confirm(rosterId: string, month: string, count: number) {
      const s = stateOf(keyOf(rosterId, month));
      s.server = count;
      s.error = undefined;
    },

    /**
     * These names' month was just read from the database: their settled keys show
     * DB values, so their errors are stale. Scoped to the loaded roster: another
     * site's refused write keeps its banner.
     */
    clearMonth(month: string, rosterIds: Iterable<string>) {
      for (const id of rosterIds) {
        const s = keys.get(keyOf(id, month));
        if (s && !s.pending && !s.chain) s.error = undefined;
      }
    },

    /** Write everything queued now and wait for everything in flight. False if a key's latest write was refused. */
    async flushAll(): Promise<boolean> {
      const live = [...keys].filter(([, s]) => s.pending || s.chain).map(([k]) => k);
      const results = await Promise.all(live.map(send));
      return results.every(Boolean);
    },

    /** A key whose latest write failed (the banner), or null. */
    firstError(): MealCountError | null {
      for (const [key, s] of keys) {
        if (s.error) {
          const [rosterId, month] = key.split('|');
          return { rosterId, month, code: s.error.code };
        }
      }
      return null;
    },
  };
}

export type MealSaveQueue = ReturnType<typeof createMealSaveQueue>;
