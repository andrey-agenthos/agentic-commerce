import {
  type ApiError,
  canonicalPostalPattern,
  coverageSpecificity,
  encodePublicId,
  parsePostalPattern,
  shippingError,
  type ShippingZone,
} from '@commerce/contracts';
import { invalid } from '../attributes/support.js';
import type { ShippingReferences } from './ports.js';

// F17 §6.1 zone rules: country rows, postal patterns and the overlap rule (BR-F17-04).

export type CountryInput = {
  country: string;
  subdivision_codes?: string[] | undefined;
  postal_include?: string[] | undefined;
  postal_exclude?: string[] | undefined;
};

export type CleanCountry = {
  country: string;
  subdivision_codes: string[];
  postal_include: string[];
  postal_exclude: string[];
};

/** Distinct by canonical form, in the spelling the merchant entered, validated (§8.2). */
function cleanPatterns(patterns: readonly string[] | undefined, field: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const [index, text] of (patterns ?? []).entries()) {
    const parsed = parsePostalPattern(text);
    if (!parsed.ok) {
      throw shippingError('INVALID_POSTAL_PATTERN', `${field}[${String(index)}]`, {
        reason: parsed.problem,
        pattern: text,
      });
    }
    if (seen.has(parsed.canonical)) continue;
    seen.add(parsed.canonical);
    out.push(text.trim());
  }
  return out;
}

/** Validates the country rows of a zone against F05 reference data (§5.2). */
export async function cleanCountries(
  rows: readonly CountryInput[],
  references: ShippingReferences,
  field = 'countries',
): Promise<CleanCountry[]> {
  const seen = new Set<string>();
  const out: CleanCountry[] = [];
  for (const [index, row] of rows.entries()) {
    const at = `${field}[${String(index)}]`;
    const country = row.country.toUpperCase();
    if (!/^[A-Z]{2}$/.test(country) || !(await references.countryExists(country))) {
      throw invalid(`${at}.country`, 'unknown_country');
    }
    if (seen.has(country)) throw invalid(`${at}.country`, 'duplicate');
    seen.add(country);
    const subdivisions = [...new Set(row.subdivision_codes ?? [])];
    if (subdivisions.length > 0) {
      const known = await references.subdivisionCodes(country);
      for (const code of subdivisions) {
        if (!known.has(code))
          throw invalid(`${at}.subdivision_codes`, 'subdivision_not_in_country', { code });
      }
    }
    out.push({
      country,
      subdivision_codes: subdivisions.sort(),
      postal_include: cleanPatterns(row.postal_include, `${at}.postal_include`),
      postal_exclude: cleanPatterns(row.postal_exclude, `${at}.postal_exclude`),
    });
  }
  return out;
}

export function specificityOf(row: CleanCountry): 1 | 2 | 3 {
  return coverageSpecificity(row);
}

export type OverlapZone = { id: string; name: string; countries: CleanCountry[] };

/** BR-F17-04: the first same-specificity overlap of `candidate` with another zone of the channel. */
export function findOverlap(
  candidate: readonly CleanCountry[],
  others: readonly OverlapZone[],
): { country: string; other: OverlapZone; specificity: 1 | 2 | 3 } | undefined {
  for (const row of candidate) {
    const specificity = specificityOf(row);
    for (const other of others) {
      const match = other.countries.find((entry) => entry.country === row.country);
      if (!match || specificityOf(match) !== specificity) continue;
      if (specificity === 1) return { country: row.country, other, specificity };
      if (specificity === 2) {
        const mine = new Set(row.subdivision_codes);
        if (match.subdivision_codes.some((code) => mine.has(code))) {
          return { country: row.country, other, specificity };
        }
      } else {
        const mine = new Set(row.postal_include.map((p) => canonicalPostalPattern(p) ?? p));
        if (match.postal_include.some((p) => mine.has(canonicalPostalPattern(p) ?? p))) {
          return { country: row.country, other, specificity };
        }
      }
    }
  }
  return undefined;
}

export function overlapError(
  found: NonNullable<ReturnType<typeof findOverlap>>,
  channelId: string,
): ApiError {
  return shippingError('ZONE_OVERLAP', 'countries', {
    country: found.country,
    other_zone_id: encodePublicId('shz', found.other.id),
    other_zone_name: found.other.name,
    channel_id: encodePublicId('chn', channelId),
    specificity: found.specificity,
  });
}

export type ZoneWarning = ShippingZone['warnings'][number];
