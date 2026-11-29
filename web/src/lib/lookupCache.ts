/**
 * Lookup lists (staff, services, filter options) shared across screens, so
 * returning to a list doesn't refetch its dropdowns. Never job rows: job data
 * is always read live (PRODUCT.md). Keyed by user and cleared on sign-out, so
 * one person's lists never reach the next person on a shared phone.
 *
 * ponytail: 5-minute TTL, so a service or user added mid-session shows up
 * within minutes, not instantly; invalidate on write if that ever matters.
 */
const TTL_MS = 5 * 60_000;

let owner: string | null = null;
const entries = new Map<string, { promise: Promise<unknown>; at: number }>();

/**
 * The cached result of `load`, or a fresh one. `load` must return null (or
 * throw) on failure: failures are never cached, and resolve to null here.
 */
export function cached<T>(userId: string, key: string, load: () => Promise<T | null>): Promise<T | null> {
  if (owner !== userId) {
    entries.clear();
    owner = userId;
  }
  const hit = entries.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.promise as Promise<T | null>;

  const entry = {
    at: Date.now(),
    promise: Promise.resolve().then(load).then(
      (value) => {
        if (value === null) evict();
        return value;
      },
      () => {
        evict();
        return null;
      },
    ),
  };
  // Only drop our own entry: a newer one may have replaced it.
  const evict = () => {
    if (entries.get(key) === entry) entries.delete(key);
  };
  entries.set(key, entry);
  return entry.promise;
}

export function clearLookupCache(): void {
  entries.clear();
  owner = null;
}
