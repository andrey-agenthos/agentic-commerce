import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestDatabase, type TestDatabase } from '../src/testing/index.js';
import { closeDatabase, configureDatabase, db, runInScope, schema, sql } from '../src/index.js';

let database: TestDatabase;

beforeAll(async () => {
  database = await startTestDatabase();
  configureDatabase({ appUrl: database.appUrl, platformUrl: database.platformUrl });
});

afterAll(async () => {
  await closeDatabase();
  await database.stop();
});

const read = <T>(fn: () => Promise<T>) => runInScope({ kind: 'platform' }, fn);

// F05.1: the migrations seed the global reference tables (class G, no tenant column, no RLS).
describe('reference data seed', () => {
  it('covers the 249 ISO 3166-1 countries with consistent codes', async () => {
    const rows = await read(() => db.select().from(schema.country));
    expect(rows).toHaveLength(249);
    expect(new Set(rows.map((row) => row.alpha3)).size).toBe(249);
    for (const row of rows) {
      expect(row.code).toMatch(/^[A-Z]{2}$/);
      expect(row.numeric_code).toMatch(/^\d{3}$/);
      expect(row.required_fields.length).toBeGreaterThan(0);
      expect(row.address_format).toContain('%');
      expect(row.data_version).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      if (row.postal_code_regex)
        expect(() => new RegExp(`^(?:${row.postal_code_regex})$`)).not.toThrow();
    }
  });

  it('knows the 27 EU members and the Greek VAT prefix', async () => {
    const rows = await read(() => db.select().from(schema.country));
    const eu = rows.filter((row) => row.is_eu_member);
    expect(eu).toHaveLength(27);
    expect(rows.find((row) => row.code === 'GR')?.vat_prefix).toBe('EL');
    expect(rows.find((row) => row.code === 'ES')?.vat_excluded_subdivisions).toContain('ES-CN');
    expect(rows.find((row) => row.code === 'BA')).toMatchObject({
      alpha3: 'BIH',
      default_currency: 'BAM',
      phone_prefix: '+387',
    });
  });

  it('covers every active ISO 4217 currency with the right minor units', async () => {
    const rows = await read(() => db.select().from(schema.currency));
    const byCode = new Map(rows.map((row) => [row.code, row]));
    const expected = [
      ...'EUR USD GBP PLN BAM RSD HRK CHF JPY KWD BHD CLF CZK HUF SEK NOK DKK CNY INR BRL AED ZAR'.split(
        ' ',
      ),
    ].filter((code) => code !== 'HRK'); // HRK was withdrawn in 2023
    for (const code of expected) expect(byCode.has(code), code).toBe(true);
    expect(byCode.has('HRK')).toBe(false);
    expect(byCode.get('JPY')?.decimals).toBe(0);
    expect(byCode.get('KWD')?.decimals).toBe(3);
    expect(byCode.get('CLF')?.decimals).toBe(4);
    expect(byCode.get('PLN')).toMatchObject({ narrow_symbol: 'zł', numeric_code: '985' });
    expect(byCode.get('CHF')?.cash_rounding_increment).toBe('0.0500');
    expect(byCode.get('XAU')?.is_active).toBe(false);
    expect(byCode.get('EUR')?.is_active).toBe(true);
    expect(rows.filter((row) => row.is_active).length).toBeGreaterThan(150);
  });

  it('seeds ISO 3166-2 subdivisions with selectable lists where Google has a closed one', async () => {
    const rows = await read(() => db.select().from(schema.countrySubdivision));
    const byCode = new Map(rows.map((row) => [row.code, row]));
    expect(byCode.get('PL-14')?.name).toBe('Mazowieckie');
    expect(byCode.get('US-CA')).toMatchObject({ short_code: 'CA', is_selectable: true });
    expect(byCode.get('US-CA')?.postal_code_regex).toBeTruthy();
    expect(
      rows.filter((row) => row.country_code === 'US' && row.is_selectable).length,
    ).toBeGreaterThanOrEqual(50);
    expect(byCode.get('PL-14')?.is_selectable).toBe(false);
  });

  it('is global data: no row-level security and readable from any scope', async () => {
    const flags = await read(() =>
      db.execute<{ relname: string; relrowsecurity: boolean }>(
        sql`select relname, relrowsecurity from pg_class where relname in ('country', 'country_subdivision', 'currency') order by relname`,
      ),
    );
    expect(flags.rows.map((row) => row.relrowsecurity)).toEqual([false, false, false]);
    const count = await runInScope(
      { kind: 'organization', organizationId: '00000000-0000-4000-8000-000000000001' },
      () => db.select({ n: sql<number>`count(*)::int` }).from(schema.country),
    );
    expect(count[0]?.n).toBe(249);
  });
});
