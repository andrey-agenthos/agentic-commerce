import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestDatabase, withClient, type TestDatabase } from '../src/testing/index.js';

let database: TestDatabase;
beforeAll(async () => {
  database = await startTestDatabase();
});
afterAll(async () => {
  await database.stop();
});

const insert = (overrides: Record<string, string | boolean> = {}) => {
  const row = {
    key: 'orders.detail.refund_button',
    namespace: 'orders',
    source_text: 'Refund',
    source_hash: 'abc',
    description: 'Button on the order page.',
    introduced_in_version: '0.1.0',
    ...overrides,
  };
  const columns = Object.keys(row);
  return {
    text: `INSERT INTO ui_message (${columns.join(', ')}) VALUES (${columns.map((_, i) => `$${String(i + 1)}`).join(', ')})`,
    values: Object.values(row),
  };
};

describe('F26 ui_namespace and ui_message (F26.1)', () => {
  it('seeds the v1 namespaces', async () => {
    await withClient(database.appUrl, async (client) => {
      const { rows } = await client.query<{ n: number }>(
        'SELECT count(*)::int AS n FROM ui_namespace',
      );
      expect(rows[0]?.n).toBeGreaterThanOrEqual(34);
    });
  });

  it('accepts a valid message and an error-code message', async () => {
    await withClient(database.appUrl, async (client) => {
      await client.query(insert());
      await client.query(
        insert({
          key: 'errors.INSUFFICIENT_STOCK',
          namespace: 'errors',
          source_text: 'Only {available} left.',
        }),
      );
      await client.query(
        insert({
          key: 'storefront.errors.INSUFFICIENT_STOCK',
          namespace: 'storefront',
          is_overridable: true,
          override_scope: 'environment',
        }),
      );
    });
  });

  it.each([
    ['a key with a bad format', { key: 'Orders.detail.x' }],
    ['a key without a dot', { key: 'orders', namespace: 'orders' }],
    [
      'a namespace that is not the key prefix',
      { key: 'orders.detail.other', namespace: 'billing' },
    ],
    ['an unknown namespace', { key: 'nope.detail.other', namespace: 'nope' }],
    ['a short description', { key: 'orders.detail.short', description: 'Too short' }],
    ['an overridable flag without a scope', { key: 'orders.detail.flag', is_overridable: true }],
    [
      'an environment override outside storefront',
      { key: 'orders.detail.env', is_overridable: true, override_scope: 'environment' },
    ],
    ['a non-https screenshot', { key: 'orders.detail.shot', screenshot_asset_url: 'http://x' }],
  ])('rejects %s', async (_name, overrides) => {
    await withClient(database.appUrl, async (client) => {
      await expect(client.query(insert(overrides))).rejects.toThrow();
    });
  });
});
