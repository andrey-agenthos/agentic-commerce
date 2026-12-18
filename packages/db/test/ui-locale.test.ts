import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Client } from 'pg';
import { startTestDatabase, withClient, type TestDatabase } from '../src/testing/index.js';

let database: TestDatabase;
beforeAll(async () => {
  database = await startTestDatabase();
});
afterAll(async () => {
  await database.stop();
});

type LocaleRow = {
  code: string;
  status: string;
  is_pseudo: boolean;
  direction: string;
  visibility: string;
  fallback_chain: string[];
  plural_categories: string[];
  ordinal_categories: string[];
  surfaces: string[];
};

const locales = async (client: Client) =>
  (await client.query<LocaleRow>('SELECT * FROM ui_locale ORDER BY sort, code')).rows;

const insertLocale = (overrides: Record<string, string | string[] | boolean> = {}) => {
  const row = {
    code: 'xx-test',
    english_name: 'Test',
    native_name: 'Test',
    plural_categories: ['one', 'other'],
    ordinal_categories: ['other'],
    ...overrides,
  };
  const columns = Object.keys(row);
  return {
    text: `INSERT INTO ui_locale (${columns.join(', ')}) VALUES (${columns.map((_, i) => `$${String(i + 1)}`).join(', ')})`,
    values: Object.values(row),
  };
};

describe('F26 ui_locale, ui_translation, ui_catalog_build (F26.2)', () => {
  it('seeds en, the eight dashboard targets, both pseudo-locales and the storefront locales', async () => {
    await withClient(database.appUrl, async (client) => {
      const rows = await locales(client);
      const byCode = new Map(rows.map((r) => [r.code, r]));
      expect(rows).toHaveLength(30);
      expect(byCode.get('en')).toMatchObject({ status: 'ga', visibility: 'everyone' });
      for (const code of ['pl', 'de', 'fr', 'es', 'it', 'nl', 'pt-BR', 'ja']) {
        expect(byCode.get(code)).toMatchObject({ status: 'planned', is_pseudo: false });
      }
      expect(byCode.get('en-XA')).toMatchObject({
        status: 'alpha',
        is_pseudo: true,
        direction: 'ltr',
        visibility: 'opt_in',
      });
      expect(byCode.get('ar-XB')).toMatchObject({
        status: 'alpha',
        is_pseudo: true,
        direction: 'rtl',
      });
      expect(byCode.get('cs')?.surfaces).toEqual(['storefront_messages']);
      expect(byCode.get('hr')).toBeDefined();
      // The shopper languages of Bosnia and Herzegovina are served (hand-written F30 SQL).
      for (const code of ['bs', 'hr', 'sr']) {
        expect(byCode.get(code), code).toMatchObject({
          status: 'beta',
          surfaces: ['storefront_messages'],
        });
      }
    });
  });

  it('keeps the seeded plural categories in step with CLDR', async () => {
    await withClient(database.appUrl, async (client) => {
      const order = ['zero', 'one', 'two', 'few', 'many', 'other'];
      const cldrLocale = (code: string) =>
        code === 'ar-XB' ? 'ar' : code === 'en-XA' ? 'en' : code;
      const cldr = (code: string, type: 'cardinal' | 'ordinal') =>
        order.filter((c) =>
          (
            new Intl.PluralRules(cldrLocale(code), { type }).resolvedOptions()
              .pluralCategories as string[]
          ).includes(c),
        );
      for (const row of await locales(client)) {
        expect(row.plural_categories, row.code).toEqual(cldr(row.code, 'cardinal'));
        expect(row.ordinal_categories, row.code).toEqual(cldr(row.code, 'ordinal'));
        expect(row.fallback_chain.at(-1), row.code).toBe('en');
      }
    });
  });

  it('accepts a locale with defaults and rejects broken rows', async () => {
    await withClient(database.appUrl, async (client) => {
      await client.query(insertLocale());
      const { rows } = await client.query<LocaleRow>(
        "SELECT * FROM ui_locale WHERE code = 'xx-test'",
      );
      expect(rows[0]).toMatchObject({
        status: 'planned',
        visibility: 'internal',
        direction: 'ltr',
        fallback_chain: ['en'],
        surfaces: ['dashboard', 'emails', 'api_messages'],
      });
      for (const bad of [
        { code: 'Bad Code' },
        { code: 'xx-bad1', fallback_chain: ['pl'] },
        { code: 'xx-bad2', fallback_chain: ['a', 'b', 'c', 'd', 'en'] },
        { code: 'xx-bad3', plural_categories: ['one'] },
        { code: 'xx-bad4', plural_categories: ['other', 'several'] },
        { code: 'xx-bad5', surfaces: ['mobile'] },
        { code: 'xx-bad6', status: 'live' },
        { code: 'xx-bad7', help_center_base_url: 'http://help.example.com' },
      ]) {
        await expect(client.query(insertLocale(bad)), JSON.stringify(bad)).rejects.toThrow();
      }
    });
  });

  it('stores translations per message and locale and removes them with the message', async () => {
    await withClient(database.appUrl, async (client) => {
      await client.query(
        `INSERT INTO ui_message (key, namespace, source_text, source_hash, description, introduced_in_version)
         VALUES ('orders.detail.tr_cascade', 'orders', 'Refund', 'abc', 'Button on the order page.', '0.1.0')`,
      );
      const translate = (locale: string, status = 'translated') =>
        client.query(
          `INSERT INTO ui_translation (message_key, locale, text, status, source_hash, origin)
           VALUES ('orders.detail.tr_cascade', $1, 'Zwrot', $2, 'abc', 'human')`,
          [locale, status],
        );
      await translate('pl');
      await expect(translate('pl')).rejects.toThrow(); // one row per (key, locale)
      await expect(translate('en')).rejects.toThrow(); // English is the message source
      await expect(translate('zz')).rejects.toThrow(); // unknown locale
      await expect(translate('de', 'final')).rejects.toThrow();
      await client.query("DELETE FROM ui_message WHERE key = 'orders.detail.tr_cascade'");
      const { rows } = await client.query(
        "SELECT 1 FROM ui_translation WHERE message_key = 'orders.detail.tr_cascade'",
      );
      expect(rows).toHaveLength(0);
    });
  });

  it('keeps one build per release, locale, namespace and revision', async () => {
    await withClient(database.ownerUrl, async (client) => {
      await client.query(
        `INSERT INTO platform_release (id, version, kind) VALUES (gen_random_uuid(), '9.9.9', 'minor')
         ON CONFLICT (version) DO NOTHING`,
      );
      const build = (revision: number, status = 'building', version = '9.9.9') =>
        client.query(
          `INSERT INTO ui_catalog_build (id, platform_version, locale, namespace, revision, content_hash, url,
             message_count, translated_count, completeness, status)
           VALUES (gen_random_uuid(), $1, 'en', 'shell', $2, 'h', 'https://cdn.example.com/x.json', 4, 4, 1, $3)`,
          [version, revision, status],
        );
      await build(1);
      await expect(build(1)).rejects.toThrow();
      await build(2);
      await expect(build(3, 'queued')).rejects.toThrow();
      await expect(build(3, 'building', '8.8.8')).rejects.toThrow(); // unknown release
    });
  });
});
