import { matchesAnyPostal, normalizePostal } from './postal.js';

// F17 §8.1 zone matching, shared by the API (`zones_covering`) and the dashboard's previews.

export type ZoneCountryCoverage = {
  country: string;
  subdivision_codes: readonly string[];
  postal_include: readonly string[];
  postal_exclude: readonly string[];
};

/** 3 = postal patterns, 2 = subdivisions, 1 = whole country (§3). The default zone is 0. */
export function coverageSpecificity(row: ZoneCountryCoverage): 1 | 2 | 3 {
  if (row.postal_include.length > 0) return 3;
  if (row.subdivision_codes.length > 0) return 2;
  return 1;
}

export type Destination = {
  country: string;
  country_area?: string | null | undefined;
  postal_code?: string | null | undefined;
};

/** `zone_country_matches`: the specificity when the row covers the destination, else 0. */
export function zoneCountryMatches(
  row: ZoneCountryCoverage,
  destination: Destination,
): 0 | 1 | 2 | 3 {
  if (row.country !== destination.country.toUpperCase()) return 0;
  const postal =
    destination.postal_code && normalizePostal(destination.postal_code) !== ''
      ? destination.postal_code
      : null;
  if (row.subdivision_codes.length > 0) {
    const area = destination.country_area ?? '';
    const accepted = row.subdivision_codes.some(
      (code) => code === area || code === `${row.country}-${area}`,
    );
    if (!accepted) return 0;
  }
  if (row.postal_include.length > 0) {
    if (postal === null || !matchesAnyPostal(row.postal_include, postal)) return 0;
  }
  if (postal !== null && matchesAnyPostal(row.postal_exclude, postal)) return 0;
  return coverageSpecificity(row);
}
