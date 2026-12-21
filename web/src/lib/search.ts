/**
 * Sanitise a free-text term before it goes into a PostgREST `or=` filter. A
 * comma, parenthesis or dot would be parsed as more filter and let the typist
 * rewrite the query, so everything but letters, digits, space and hyphen is
 * dropped (an allowlist beats escaping). The length cap keeps a pasted essay out of the URL.
 */
export function searchTerm(raw: string): string {
  const clean = raw
    .replace(/[^\p{L}\p{N} -]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40);

  // Plates are printed 123-45-678 but stored bare, so a term that is only
  // digits and separators is collapsed to match. Anything with a letter is
  // left alone — a billing code's hyphens are part of the value.
  return /^[\d -]+$/.test(clean) ? clean.replace(/[ -]/g, '') : clean;
}

/** Car lookup (0037) searches "contains" from this many normalised characters. */
export const LOOKUP_MIN = 4;

/**
 * The Car lookup query as `lookup_vehicle` normalises it (0037): upper case,
 * only A-Z and 0-9 kept (spaces, hyphens, quotes, % and _ dropped). The server
 * re-applies the same rule, so this only drives the button and the hint.
 */
export function lookupQuery(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/**
 * The "Worked by" text for a Car lookup row (0045 `crew`), or null to hide the
 * line: blank, NULL (nobody named) or missing (a database before 0045).
 */
export function crewLine(crew: string | null | undefined): string | null {
  return crew?.trim() || null;
}

interface VehicleFields {
  plate: string | null;
  vin: string | null;
  brand: string | null;
}

/** Car lookup rows grouped by car (plate + VIN), in first-seen order, jobs kept in row order (newest first). */
export function groupByVehicle<T extends VehicleFields>(rows: T[]) {
  const groups = new Map<string, { plate: string | null; vin: string | null; brand: string | null; jobs: T[] }>();
  for (const r of rows) {
    // ponytail: a job missing its plate or VIN starts its own group; merge on either key if that shows up in practice.
    const key = `${r.plate ?? ''}|${r.vin ?? ''}`;
    const g = groups.get(key);
    if (g) {
      g.jobs.push(r);
      g.brand ??= r.brand;
    } else {
      groups.set(key, { plate: r.plate, vin: r.vin, brand: r.brand, jobs: [r] });
    }
  }
  return [...groups.values()];
}
