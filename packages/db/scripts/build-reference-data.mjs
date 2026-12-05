// Builds the reference-data seed (F05.1): ISO 3166-1/-2, ISO 4217, CLDR names and Google i18n
// address rules into one idempotent SQL migration. Run it for a platform release that updates the
// data, never for a normal change:
//
//   pnpm --filter @commerce/db exec drizzle-kit generate --custom --name reference_data_<yyyy_mm>
//   pnpm --filter @commerce/db run reference-data -- migrations/<the file drizzle-kit created>.sql
//
// The output upserts every row (`ON CONFLICT DO UPDATE`), so a later release is just another
// migration. Sources are listed in `reference-data/README.md`. Needs network access and Node with
// full ICU (CLDR names come from `Intl`). Not part of `pnpm check`.
import { writeFileSync } from 'node:fs';

const SOURCES = {
  google: 'https://chromium-i18n.appspot.com/ssl-address/data',
  countries:
    'https://raw.githubusercontent.com/lukes/ISO-3166-Countries-with-Regional-Codes/master/all/all.json',
  extra: 'https://raw.githubusercontent.com/annexare/Countries/master/dist/countries.min.json',
  subdivisions: 'https://salsa.debian.org/iso-codes-team/iso-codes/-/raw/main/data/iso_3166-2.json',
  currencies: 'https://raw.githubusercontent.com/datasets/currency-codes/main/data/codes-all.csv',
};

/** CLDR locales whose names are stored. Lookups fall back to the language, then to English. */
const LOCALES = [
  'bs', 'hr', 'sr', 'sr-Latn', 'sl', 'mk', 'sq', 'de', 'fr', 'it', 'es', 'pt', 'nl', 'pl', 'cs',
  'sk', 'hu', 'ro', 'bg', 'el', 'tr', 'ru', 'uk', 'sv', 'da', 'nb', 'fi', 'ja', 'zh', 'ko', 'ar',
]; // prettier-ignore

const EU_MEMBERS = new Set(
  'AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE'.split(' '),
);
/** Special territories outside the EU VAT area (F05 §5.10 `vat_excluded_subdivisions`). */
const VAT_EXCLUDED = {
  ES: ['ES-CN', 'ES-CE', 'ES-ML'],
  FR: ['FR-971', 'FR-972', 'FR-973', 'FR-974', 'FR-976'],
  GR: ['GR-69'],
};

/** Funds, precious metals and test codes: ISO 4217 but never a channel currency. */
const NOT_SELLABLE = new Set(
  'BOV CHE CHW CLF COU MXV USN UYI UYW XAG XAU XBA XBB XBC XBD XDR XPD XPT XSU XTS XUA XXX'.split(
    ' ',
  ),
);
/** Smallest cash unit where it is coarser than the minor unit (POS only, informational). */
const CASH_ROUNDING = {
  CHF: 0.05,
  AUD: 0.05,
  CAD: 0.05,
  NZD: 0.1,
  SGD: 0.05,
  MYR: 0.05,
  DKK: 0.5,
  HUF: 5,
};

/** Google's `require`/`upper` letters to Address VO fields. */
const FIELD_OF = {
  A: 'street_address_1',
  C: 'city',
  D: 'city_area',
  S: 'country_area',
  Z: 'postal_code',
};

const STATE_LABELS = new Set(
  'state province county region prefecture area district department emirate island oblast parish do_si voivodeship'.split(
    ' ',
  ),
);
const CITY_LABELS = new Set(['city', 'town', 'suburb', 'district', 'post_town']);
const POSTAL_LABELS = new Set(['postal', 'zip', 'pin', 'eircode', 'postcode']);

const OVERRIDES = {
  subdivision_label: {
    PL: 'voivodeship',
    ES: 'province',
    IT: 'province',
    DE: 'state',
    AT: 'state',
  },
  postal_code_label: {
    GB: 'postcode',
    AU: 'postcode',
    NZ: 'postcode',
    ZA: 'postcode',
    IE: 'eircode',
  },
  /** Postal codes that are written with a space the shopper often leaves out. */
  insert_space_at: { CA: 3, NL: 4, SE: 3, SK: 3, CZ: 3, GR: 3, IE: 3, GB: -3 },
};

/** ISO's own spelling of some types differs from the labels of F05 §5.10. */
const TYPE_ALIASES = { voivodship: 'voivodeship' };
const typeSlug = (type) => {
  const slug = type
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '');
  return TYPE_ALIASES[slug] ?? slug;
};

async function fetchText(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: ${String(response.status)}`);
  return response.text();
}
const fetchJson = async (url) => JSON.parse(await fetchText(url));

/** Runs `task` over `items` with a small pool; the Google endpoint is one request per country. */
async function mapPool(items, size, task) {
  const results = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: size }, async () => {
      while (next < items.length) {
        const index = next++;
        results[index] = await task(items[index]);
      }
    }),
  );
  return results;
}

function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') ((cell += '"'), i++);
      else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"') quoted = true;
    else if (char === ',') (row.push(cell), (cell = ''));
    else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      cell = '';
      if (row.some((value) => value !== '')) rows.push(row);
      row = [];
    } else cell += char;
  }
  if (cell !== '' || row.length > 0) (row.push(cell), rows.push(row));
  const [header, ...body] = rows;
  return body.map((values) => Object.fromEntries(header.map((name, i) => [name, values[i] ?? ''])));
}

const split = (value) => (value ? value.split('~') : []);
const lettersOf = (value) => [...new Set((value ?? '').split(''))];
const mapFields = (letters) => lettersOf(letters).flatMap((letter) => FIELD_OF[letter] ?? []);

function displayNames(type) {
  const english = new Intl.DisplayNames(['en'], { type });
  const byLocale = LOCALES.map((locale) => [locale, new Intl.DisplayNames([locale], { type })]);
  return {
    english: (code) => english.of(code),
    localized: (code, englishName) => {
      const names = {};
      for (const [locale, formatter] of byLocale) {
        const name = formatter.of(code);
        if (name && name !== code && name !== englishName) names[locale] = name;
      }
      return names;
    },
  };
}

function anchored(source, label) {
  try {
    new RegExp(`^(?:${source})$`);
    return source;
  } catch {
    console.warn(`dropped postal code pattern of ${label}: not valid in JavaScript`);
    return null;
  }
}

function buildCurrencies(csv) {
  const names = displayNames('currency');
  const wide = (code, display) =>
    new Intl.NumberFormat('en-001', { style: 'currency', currency: code, currencyDisplay: display })
      .formatToParts(0)
      .find((part) => part.type === 'currency')?.value ?? code;
  const byCode = new Map();
  for (const row of parseCsv(csv)) {
    const code = row.AlphabeticCode;
    if (!/^[A-Z]{3}$/.test(code) || row.WithdrawalDate !== '') continue; // withdrawn rows are history
    if (byCode.has(code)) continue;
    const decimals = Number(row.MinorUnit);
    const englishName = names.english(code) ?? row.Currency;
    const narrow = wide(code, 'narrowSymbol');
    const symbol = wide(code, 'symbol');
    byCode.set(code, {
      code,
      numeric_code: row.NumericCode.padStart(3, '0'),
      name: englishName,
      localized_names: names.localized(code, englishName),
      symbol: symbol === code && narrow !== code ? narrow : symbol,
      narrow_symbol: narrow,
      decimals: Number.isInteger(decimals) ? decimals : 2,
      cash_rounding_increment: CASH_ROUNDING[code] ?? null,
      format_pattern: `¤#,##0${Number.isInteger(decimals) && decimals > 0 ? `.${'0'.repeat(decimals)}` : decimals === 0 ? '' : '.00'}`,
      is_active: !NOT_SELLABLE.has(code),
    });
  }
  return [...byCode.values()].sort((a, b) => a.code.localeCompare(b.code));
}

function postalNormalization(code, zipex) {
  const normalization = {};
  if (zipex.some((example) => /[A-Za-z]/.test(example))) normalization.uppercase = true;
  const space = OVERRIDES.insert_space_at[code];
  if (space !== undefined) {
    normalization.strip = '[\\s]';
    normalization.insert_space_at = space;
  }
  return normalization;
}

function buildCountry({ iso, extra, google, defaults, currencies, dataVersion, names }) {
  const code = iso['alpha-2'];
  const englishName = names.english(code) ?? iso.name;
  const zipex = split((google.zipex ?? '').replaceAll(',', '~'));
  const require = google.require ?? defaults.require;
  const stateLabel = google.state_name_type ?? OVERRIDES.subdivision_label[code] ?? 'region';
  const cityLabel = google.locality_name_type ?? defaults.locality_name_type;
  const postalLabel =
    google.zip_name_type ?? OVERRIDES.postal_code_label[code] ?? defaults.zip_name_type;
  const phone = String(extra?.phone?.[0] ?? '');
  const currency = extra?.currency?.[0];
  const eu = EU_MEMBERS.has(code);
  return {
    code,
    alpha3: iso['alpha-3'],
    numeric_code: iso['country-code'],
    name: englishName,
    localized_names: names.localized(code, englishName),
    continent: extra?.continent ?? 'AN',
    is_eu_member: eu,
    is_eu_vat_territory: eu,
    vat_excluded_subdivisions: VAT_EXCLUDED[code] ?? [],
    vat_prefix: eu ? (code === 'GR' ? 'EL' : code) : null,
    default_currency: currency && currencies.has(currency) ? currency : null,
    phone_prefix: /^\d{1,4}$/.test(phone) ? `+${phone}` : null,
    address_format: google.fmt ?? defaults.fmt,
    address_latin_format: google.lfmt ?? null,
    required_fields: mapFields(require),
    uppercase_fields: mapFields(google.upper),
    postal_code_regex: google.zip ? anchored(google.zip, code) : null,
    postal_code_examples: zipex,
    postal_code_normalization: postalNormalization(code, zipex),
    postal_code_label: POSTAL_LABELS.has(postalLabel) ? postalLabel : 'postal',
    subdivision_label: STATE_LABELS.has(stateLabel) ? stateLabel : 'region',
    city_label: CITY_LABELS.has(cityLabel) ? cityLabel : 'city',
    requires_postal_code: require.includes('Z'),
    requires_subdivision: require.includes('S'),
    is_active: true,
    data_version: dataVersion,
  };
}

/** ISO 3166-2 for every country, flagged selectable where Google lists a closed set. */
function buildSubdivisions(country, iso2, google) {
  const code = country.code;
  const rows = new Map();
  for (const entry of iso2.get(code) ?? []) {
    rows.set(entry.code, {
      code: entry.code,
      name: entry.name,
      type: typeSlug(entry.type),
      parent_code: entry.parent ?? null,
      is_selectable: false,
    });
  }
  const keys = split(google.sub_keys);
  const isoIds = split(google.sub_isoids);
  const names = split(google.sub_names);
  const localNames = split(google.sub_lnames);
  const zips = split(google.sub_zips);
  keys.forEach((key, index) => {
    const subCode = `${code}-${isoIds[index] ?? key}`;
    const known = rows.get(subCode);
    const short = /^[A-Z0-9]{1,3}$/.test(key) ? key : null;
    const local =
      localNames[index] ?? (short === null && key !== (known?.name ?? names[index]) ? key : null);
    rows.set(subCode, {
      code: subCode,
      name: known?.name ?? names[index] ?? key,
      type: known?.type,
      parent_code: known?.parent_code ?? null,
      local_name: local,
      short_code: short,
      postal_code_regex: zips[index] ? `^(?:${zips[index]})` : null,
      is_selectable: true,
      order: index,
    });
  });
  const ordered = [...rows.values()].sort(
    (a, b) => (a.order ?? 1e6) - (b.order ?? 1e6) || a.name.localeCompare(b.name),
  );
  return ordered.map((row, index) => ({
    code: row.code,
    country_code: code,
    name: row.name,
    local_name: row.local_name ?? null,
    localized_names: {},
    short_code: row.short_code ?? null,
    type: row.type ?? country.subdivision_label,
    parent_code: row.parent_code ?? null,
    postal_code_regex: row.postal_code_regex ?? null,
    is_selectable: row.is_selectable,
    is_active: true,
    sort_order: index,
  }));
}

/** `INSERT … SELECT FROM jsonb_populate_recordset` keeps the migration compact and reviewable. */
function upsert(table, key, columns, rows, tag) {
  const json = rows.map((row) => JSON.stringify(row)).join(',\n');
  const updates = columns.filter((column) => column !== key).map((c) => `"${c}" = EXCLUDED."${c}"`);
  const list = columns.map((column) => `"${column}"`).join(', ');
  return [
    `INSERT INTO "${table}" (${list})`,
    `SELECT ${list} FROM jsonb_populate_recordset(NULL::"${table}", $${tag}$[`,
    json,
    `]$${tag}$::jsonb)`,
    `ON CONFLICT ("${key}") DO UPDATE SET ${updates.join(', ')}${table === 'country' || table === 'currency' ? ', "updated_at" = now()' : ''};`,
  ].join('\n');
}

async function main() {
  const out = process.argv.at(-1);
  if (!out || !out.endsWith('.sql')) throw new Error('Pass the output .sql migration path.');
  const dataVersion = new Date().toISOString().slice(0, 10);

  const [isoList, extra, isoCodes, csv, defaults] = await Promise.all([
    fetchJson(SOURCES.countries),
    fetchJson(SOURCES.extra),
    fetchJson(SOURCES.subdivisions),
    fetchText(SOURCES.currencies),
    fetchJson(`${SOURCES.google}/ZZ`),
  ]);
  const iso2 = new Map();
  for (const entry of isoCodes['3166-2']) {
    const country = entry.code.slice(0, 2);
    iso2.set(country, [...(iso2.get(country) ?? []), entry]);
  }
  const currencies = buildCurrencies(csv);
  const currencyCodes = new Set(currencies.map((currency) => currency.code));
  const names = displayNames('region');

  const googleRules = new Map(
    await mapPool(isoList, 8, async (iso) => [
      iso['alpha-2'],
      await fetchJson(`${SOURCES.google}/${iso['alpha-2']}`),
    ]),
  );
  const countries = isoList
    .map((iso) =>
      buildCountry({
        iso,
        extra: extra[iso['alpha-2']],
        google: googleRules.get(iso['alpha-2']),
        defaults,
        currencies: currencyCodes,
        dataVersion,
        names,
      }),
    )
    .sort((a, b) => a.code.localeCompare(b.code));
  const subdivisions = countries.flatMap((country) =>
    buildSubdivisions(country, iso2, googleRules.get(country.code)),
  );

  const columns = (rows) => Object.keys(rows[0]);
  const sql = [
    `-- Reference data ${dataVersion}: ${String(countries.length)} countries, ${String(subdivisions.length)} subdivisions, ${String(currencies.length)} currencies.`,
    '-- Generated by packages/db/scripts/build-reference-data.mjs; do not edit. Sources: reference-data/README.md.',
    upsert('currency', 'code', columns(currencies), currencies, 'currencies'),
    upsert('country', 'code', columns(countries), countries, 'countries'),
    // parent_code references rows of the same statement; foreign keys are checked at its end.
    upsert('country_subdivision', 'code', columns(subdivisions), subdivisions, 'subdivisions'),
  ].join('\n--> statement-breakpoint\n');
  writeFileSync(out, `${sql}\n`);
  console.log(
    `${out}: ${String(countries.length)} countries, ${String(subdivisions.length)} subdivisions, ${String(currencies.length)} currencies`,
  );
}

await main();
