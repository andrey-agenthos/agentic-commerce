import { ApiRequestError } from '@commerce/api-client';
import {
  MAX_ZONE_POSTAL_PATTERNS,
  parsePostalPattern,
  shippingZoneCreate,
  shippingZoneUpdate,
  type Country,
  type ErrorBody,
  type PostalPatternProblem,
  type ShippingZone,
} from '@commerce/contracts';
import {
  checkEntries,
  entriesFromObject,
  entriesToObject,
  type MetadataEntry,
} from '../../../shared/form';
import type { Translate } from '../../../shared/i18n';
import { shippingMessages as m } from './messages';

/** How a country row narrows its country (F17 §3): the whole country, regions or postal codes. */
export type ZoneScope = 'country' | 'regions' | 'postal';

export type CountryRowValues = {
  country: string;
  scope: ZoneScope;
  subdivision_codes: string[];
  postal_include: string[];
  postal_exclude: string[];
};

export type ZoneValues = {
  name: string;
  description: string;
  is_default: boolean;
  is_active: boolean;
  countries: CountryRowValues[];
  channel_ids: string[];
  warehouse_ids: string[];
  metadata: MetadataEntry[];
  private_metadata: MetadataEntry[];
};

export type ZoneTemplate = 'poland' | 'eu' | 'world';
export const ZONE_TEMPLATES: readonly ZoneTemplate[] = ['poland', 'eu', 'world'];

export function countryRow(country: string): CountryRowValues {
  return {
    country,
    scope: 'country',
    subdivision_codes: [],
    postal_include: [],
    postal_exclude: [],
  };
}

export function scopeOf(row: {
  subdivision_codes: readonly string[];
  postal_include: readonly string[];
  postal_exclude: readonly string[];
}): ZoneScope {
  if (row.postal_include.length > 0 || row.postal_exclude.length > 0) return 'postal';
  return row.subdivision_codes.length > 0 ? 'regions' : 'country';
}

/** 1 whole country, 2 regions, 3 postal codes, as the server computes it. */
export function specificityOfRow(row: CountryRowValues): 1 | 2 | 3 {
  if (row.scope === 'postal' && row.postal_include.length > 0) return 3;
  if (row.scope === 'regions' && row.subdivision_codes.length > 0) return 2;
  return 1;
}

export function zoneToValues(zone: ShippingZone): ZoneValues {
  return {
    name: zone.name,
    description: zone.description ?? '',
    is_default: zone.is_default,
    is_active: zone.is_active,
    countries: zone.countries.map((row) => ({
      country: row.country,
      scope: scopeOf(row),
      subdivision_codes: [...row.subdivision_codes],
      postal_include: [...row.postal_include],
      postal_exclude: [...row.postal_exclude],
    })),
    channel_ids: [...zone.channel_ids],
    warehouse_ids: [...zone.warehouse_ids],
    metadata: entriesFromObject(zone.metadata),
    private_metadata: entriesFromObject(zone.private_metadata),
  };
}

/** An unsaved zone (version 0) the create page edits; `template` prefills it. */
export function draftZone(
  template: ZoneTemplate | undefined,
  euCountries: readonly string[],
  name: string,
): ShippingZone {
  const now = new Date(0).toISOString();
  const codes = template === 'poland' ? ['PL'] : template === 'eu' ? euCountries : [];
  return {
    id: '',
    name: template === undefined ? '' : name,
    description: null,
    is_default: template === 'world',
    is_active: true,
    external_reference: null,
    countries: codes.map((country) => ({
      country,
      subdivision_codes: [],
      postal_include: [],
      postal_exclude: [],
      specificity: 1,
    })),
    warehouse_ids: [],
    channel_ids: [],
    method_count: 0,
    methods: [],
    warnings: [],
    metadata: {},
    private_metadata: {},
    version: 0,
    created_at: now,
    updated_at: now,
  };
}

type CountryInput = {
  country: string;
  subdivision_codes?: string[];
  postal_include?: string[];
  postal_exclude?: string[];
};

export function countriesPayload(rows: readonly CountryRowValues[]): CountryInput[] {
  return rows.map((row) => ({
    country: row.country,
    ...(row.scope === 'regions' && row.subdivision_codes.length > 0
      ? { subdivision_codes: row.subdivision_codes }
      : {}),
    ...(row.scope === 'postal' && row.postal_include.length > 0
      ? { postal_include: row.postal_include }
      : {}),
    ...(row.scope === 'postal' && row.postal_exclude.length > 0
      ? { postal_exclude: row.postal_exclude }
      : {}),
  }));
}

/** The fields of `shipping_zone.create` / `.update`; with `changed`, only those that changed. */
export function zoneBody(values: ZoneValues, changed: ReadonlySet<string> | null) {
  const take = (field: string) => changed === null || changed.has(field);
  return {
    ...(take('name') ? { name: values.name.trim() } : {}),
    ...(take('description')
      ? { description: values.description.trim() === '' ? null : values.description.trim() }
      : {}),
    ...(take('is_default') ? { is_default: values.is_default } : {}),
    ...(take('is_active') ? { is_active: values.is_active } : {}),
    ...(take('countries') || take('is_default')
      ? { countries: values.is_default ? [] : countriesPayload(values.countries) }
      : {}),
    ...(take('metadata') ? { metadata: entriesToObject(values.metadata) } : {}),
    ...(take('private_metadata')
      ? { private_metadata: entriesToObject(values.private_metadata) }
      : {}),
  };
}

/** What the contract schema validates before a save (FE-60); the id stands in for create. */
export function schemaPayload(values: ZoneValues, id: string) {
  return id === ''
    ? {
        ...zoneBody(values, null),
        channel_ids: values.channel_ids,
        warehouse_ids: values.warehouse_ids,
      }
    : { ...zoneBody(values, null), id };
}

export const createSchema = shippingZoneCreate.input;
export const updateSchema = shippingZoneUpdate.input;

function isProblem(reason: string): reason is PostalPatternProblem {
  return Object.hasOwn(m.problem, reason);
}

/** A pattern list's first problem per entry, for inline validation as the user types. */
export function patternProblem(text: string): PostalPatternProblem | null {
  const parsed = parsePostalPattern(text);
  return parsed.ok ? null : parsed.problem;
}

type Issue = { name: string; message: string };

/** Rules the contract schema cannot express in the user's language (name, countries, patterns, metadata). */
export function zoneIssues(values: ZoneValues, t: Translate): Issue[] {
  const issues: Issue[] = [];
  if (values.name.trim() === '') issues.push({ name: 'name', message: t(m.form.nameRequired) });
  if (!values.is_default && values.countries.length === 0) {
    issues.push({ name: 'countries', message: t(m.form.countriesRequired) });
  }
  if (!values.is_default) {
    values.countries.forEach((row, index) => {
      if (row.scope !== 'postal') return;
      for (const list of ['postal_include', 'postal_exclude'] as const) {
        if (row[list].length > MAX_ZONE_POSTAL_PATTERNS) {
          issues.push({
            name: `countries.${String(index)}.${list}`,
            message: t(m.form.tooManyPatterns, { max: MAX_ZONE_POSTAL_PATTERNS }),
          });
          continue;
        }
        row[list].forEach((pattern, at) => {
          const problem = patternProblem(pattern);
          if (problem)
            issues.push({
              name: `countries.${String(index)}.${list}.${String(at)}`,
              message: t(m.problem[problem]),
            });
        });
      }
    });
  }
  for (const name of ['metadata', 'private_metadata'] as const) {
    checkEntries(values[name]).rows.forEach((problem, index) => {
      if (problem)
        issues.push({ name: `${name}.${String(index)}.key`, message: t(m.form.metadataInvalid) });
    });
  }
  return issues;
}

export type ErrorContext = {
  t: Translate;
  countryName: (code: string) => string;
  channelName: (id: string) => string | undefined;
};

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

/**
 * Re-words the zone errors with their `field` and `details` (F17 §12.2): the same error, now in
 * the user's language and pointing at the input the form shows.
 */
export function localizeZoneError(error: ApiRequestError, context: ErrorContext): ApiRequestError {
  const body = error.body;
  if (!body) return error;
  const { t } = context;
  const errors = body.errors.map((item): ErrorBody['errors'][number] => {
    const details = item.details ?? {};
    switch (item.code) {
      case 'ZONE_OVERLAP':
        return {
          ...item,
          field: 'countries',
          message: t(m.errors.overlap, {
            country: context.countryName(text(details['country'])),
            zone: text(details['other_zone_name']) || t(m.errors.unknownZone),
            channel: context.channelName(text(details['channel_id'])) ?? t(m.errors.unknownChannel),
          }),
        };
      case 'DEFAULT_ZONE_CONFLICT':
        return {
          ...item,
          field: 'channel_ids',
          message: t(m.errors.defaultConflict, {
            channel: context.channelName(text(details['channel_id'])) ?? t(m.errors.unknownChannel),
          }),
        };
      case 'INVALID_POSTAL_PATTERN': {
        const reason = text(details['reason']);
        return {
          ...item,
          message: isProblem(reason)
            ? t(m.problem[reason])
            : t(m.errors.invalidPattern, {
                pattern: text(details['pattern']),
                reason: text(details['reason']),
              }),
        };
      }
      case 'UNIQUE':
        return item.field === 'name' ? { ...item, message: t(m.errors.unique) } : item;
      default:
        return item;
    }
  });
  return new ApiRequestError(error.status, { ...body, errors }, error.requestId);
}

/** Names of the DEPENDENCY blockers of a delete, for the confirmation dialog. */
export function blockerTypes(error: unknown): string[] {
  if (!(error instanceof ApiRequestError) || error.code !== 'DEPENDENCY') return [];
  const blockers = (error.details?.['blockers'] ?? []) as { type?: string; count?: number }[];
  return blockers.map((blocker) =>
    blocker.count === undefined
      ? text(blocker.type)
      : `${text(blocker.type)} (${String(blocker.count)})`,
  );
}

const EUROPE = 'EU';

/** Codes for the quick actions of the picker. */
export function quickCodes(countries: readonly Country[], kind: 'eu' | 'europe'): string[] {
  return countries
    .filter((country) => (kind === 'eu' ? country.is_eu_member : country.continent === EUROPE))
    .map((country) => country.code);
}
