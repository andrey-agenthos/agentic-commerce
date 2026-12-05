import { db, schema } from '@commerce/db';
import type { EnvironmentLocales } from './ports.js';

/** EU member states (Omnibus applies, F05 §5.1.4). */
const EU_MEMBERS: ReadonlySet<string> = new Set(
  'AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE'.split(' '),
);

/** §8.1: `eu-central` stores default to Germany, `us-east` to the United States. */
const REGION_DEFAULT_COUNTRY: Readonly<Record<string, string>> = {
  'eu-central': 'DE',
  'us-east': 'US',
};

/** The default country of a region (§8.1); regions without an entry fall back to the store's. */
export function regionDefaultCountry(regionCode: string): string | undefined {
  return REGION_DEFAULT_COUNTRY[regionCode];
}

export function defaultOmnibusMode(country: string): 'off' | 'eu' {
  return EU_MEMBERS.has(country) ? 'eu' : 'off';
}

export type ProvisionStoreSettings = {
  /** The store's name becomes `store_name`. */
  storeName: string;
  /** IANA zone of the store, else of the region; `UTC` when neither is known. */
  timezone?: string | null | undefined;
  /** The store's own default country, used before the region's. */
  storeDefaultCountry?: string | null | undefined;
  regionCode: string;
  /** BCP-47 tag of the store's default locale; `en` when absent. */
  defaultLocale?: string | null | undefined;
};

/**
 * F05 §8.1, called by F02 environment provisioning (F02.13) inside the provisioning transaction,
 * in the new environment's scope (`runInScope`). Idempotent: a second call changes nothing
 * (BR-F05-01, exactly one row per environment). Environment clone (copying the source's row and
 * resetting `vat_id_validation_status`) is F02's cross-environment job and not part of this slice.
 */
export async function provisionStoreSettings(
  input: ProvisionStoreSettings,
  locales?: EnvironmentLocales,
): Promise<{ created: boolean; defaultCountry: string }> {
  const defaultCountry =
    input.storeDefaultCountry ?? regionDefaultCountry(input.regionCode) ?? 'DE';
  const inserted = await db
    .insert(schema.storeSettings)
    .values({
      store_name: input.storeName,
      timezone: input.timezone ?? 'UTC',
      default_country: defaultCountry,
      number_formats: schema.DEFAULT_NUMBER_FORMATS,
      catalog_settings: {
        ...schema.DEFAULT_CATALOG_SETTINGS,
        omnibus_mode: defaultOmnibusMode(defaultCountry),
      },
      address_settings: schema.DEFAULT_ADDRESS_SETTINGS,
      data_retention: schema.DEFAULT_DATA_RETENTION,
    })
    .onConflictDoNothing()
    .returning({ environment_id: schema.storeSettings.environment_id });
  const created = inserted.length > 0;
  if (created) await locales?.createDefault(input.defaultLocale ?? 'en');
  return { created, defaultCountry };
}
