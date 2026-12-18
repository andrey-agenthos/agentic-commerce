import 'reflect-metadata';
import { encodePublicId, type EventEnvelope } from '@commerce/contracts';
import { configureDatabase, closeDatabase, db, newId, runInScope, schema, sql } from '@commerce/db';
import { startTestDatabase, type TestDatabase } from '@commerce/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { analyticsSalesConsumer, lineFigures } from '../src/consumers/analytics.js';

/**
 * B1A.1 (F22 §8.13 subset): order events post the sales ledger and the daily product rollup the
 * best-selling sorts read.
 */

const orgId = newId();
const envId = newId();
const scope = { kind: 'environment', organizationId: orgId, environmentId: envId } as const;
const channelId = newId();
const orderId = newId();
const productA = newId();
const productB = newId();
const lineA = newId();
const lineB = newId();
let database: TestDatabase;

const money = (net: string, gross: string) => ({ net, gross });

function line(
  id: string,
  productId: string,
  quantity: number,
  unit: string,
  total: [string, string],
  cancelled = 0,
) {
  return {
    id: encodePublicId('orl', id),
    variant_id: null,
    product_id: encodePublicId('prd', productId),
    sku: null,
    quantity,
    quantity_cancelled: cancelled,
    undiscounted_unit_price: money(unit, unit),
    unit_price: money(unit, unit),
    total_price: money(total[0], total[1]),
    is_gift: false,
    is_gift_card: false,
    bundle_parent_line_id: null,
  };
}

function envelope(type: string, lines: unknown[], occurredAt: string, isTest = false) {
  return {
    id: newId(),
    type,
    schema_version: 1,
    occurred_at: occurredAt,
    organization_id: orgId,
    environment_id: envId,
    actor: { type: 'system', id: null },
    subject: { type: 'order', id: orderId },
    sequence: 1,
    subject_sequence: 1,
    channel_id: channelId,
    data: {
      id: encodePublicId('ord', orderId),
      channel: { id: encodePublicId('chn', channelId) },
      currency: 'BAM',
      placed_at: '2026-12-10T10:00:00.000Z',
      lines,
    },
    changes: null,
    correlation_id: null,
    causation_id: null,
    is_test: isTest,
  } satisfies EventEnvelope;
}

const handle = (event: EventEnvelope) =>
  analyticsSalesConsumer.handle(event, { attempt: 1, scope });

async function daily() {
  return runInScope(scope, () =>
    db.execute<{
      product_id: string;
      local_date: string;
      orders_count: number;
      units_sold: number;
      gross_sales: string;
      discounts: string;
      returns: string;
      net_sales: string;
    }>(sql`select product_id, local_date::text, orders_count, units_sold, gross_sales::text,
             discounts::text, returns::text, net_sales::text
           from analytics_daily_product order by local_date, product_id`),
  ).then((result) => result.rows);
}

beforeAll(async () => {
  database = await startTestDatabase();
  configureDatabase({ appUrl: database.appUrl, platformUrl: database.platformUrl });
  const storeId = newId();
  await runInScope({ kind: 'platform' }, () =>
    db.insert(schema.organization).values({
      id: orgId,
      name: 'Org',
      slug: 'analytics-worker-org',
      primary_email: 'o@example.com',
      default_region_code: 'eu-central',
      home_region_code: 'eu-central',
    }),
  );
  await runInScope({ kind: 'organization', organizationId: orgId }, async () => {
    await db.insert(schema.store).values({
      id: storeId,
      organization_id: orgId,
      name: 'Shop',
      slug: 'shop',
      default_region_code: 'eu-central',
    });
    await db.insert(schema.environment).values({
      id: envId,
      organization_id: orgId,
      store_id: storeId,
      name: 'Production',
      slug: 'production',
      type: 'production',
      region_code: 'eu-central',
      platform_version: '1.0.0',
    });
  });
});

afterAll(async () => {
  await closeDatabase();
  await database.stop();
});

describe('analytics sales consumer', () => {
  it('computes the ledger figures of a line', () => {
    const sold = line(lineA, productA, 4, '10.0000', ['36.0000', '43.2000']);
    expect(lineFigures(sold, 4, 1)).toEqual({
      quantity: 4,
      gross_sales: '40.0000',
      discounts: '4.0000',
      returns: '0.0000',
      net_sales: '36.0000',
      taxes: '7.2000',
      total_sales: '43.2000',
    });
    expect(lineFigures(sold, 1, -1)).toEqual({
      quantity: -1,
      gross_sales: '0.0000',
      discounts: '0.0000',
      returns: '9.0000',
      net_sales: '-9.0000',
      taxes: '-1.8000',
      total_sales: '-10.8000',
    });
  });

  it('posts a placed order once per line and adds it to the daily product rollup', async () => {
    const placed = envelope(
      'order.created',
      [
        line(lineA, productA, 4, '10.0000', ['36.0000', '43.2000']),
        line(lineB, productB, 1, '5.0000', ['5.0000', '6.0000']),
      ],
      '2026-12-10T10:00:00.000Z',
    );
    await handle(placed);
    // A redelivered event adds nothing.
    await handle(placed);
    const rows = await daily();
    expect(rows).toHaveLength(2);
    const a = rows.find((row) => row.product_id === productA);
    expect(a).toMatchObject({
      local_date: '2026-12-10',
      orders_count: 1,
      units_sold: 4,
      gross_sales: '40.0000',
      discounts: '4.0000',
      net_sales: '36.0000',
    });
    const ledger = await runInScope(scope, () =>
      db.execute<{ n: number }>(
        sql`select count(*)::int as n from analytics_sales_ledger where kind = 'placed'`,
      ),
    );
    expect(ledger.rows[0]?.n).toBe(2);
  });

  it('takes cancelled units off on the date of the cancellation', async () => {
    await handle(
      envelope(
        'order.cancelled',
        [
          line(lineA, productA, 4, '10.0000', ['36.0000', '43.2000'], 1),
          line(lineB, productB, 1, '5.0000', ['5.0000', '6.0000']),
        ],
        '2026-12-12T09:00:00.000Z',
      ),
    );
    const rows = (await daily()).filter((row) => row.product_id === productA);
    expect(rows).toEqual([
      expect.objectContaining({ local_date: '2026-12-10', units_sold: 4 }),
      expect.objectContaining({
        local_date: '2026-12-12',
        orders_count: 0,
        units_sold: -1,
        returns: '9.0000',
        net_sales: '-9.0000',
      }),
    ]);
  });

  it('ignores test events', async () => {
    await handle(
      envelope(
        'order.created',
        [line(newId(), productA, 7, '1.0000', ['7.0000', '7.0000'])],
        '2026-12-14T10:00:00.000Z',
        true,
      ),
    );
    expect((await daily()).some((row) => row.local_date === '2026-12-14')).toBe(false);
  });
});
