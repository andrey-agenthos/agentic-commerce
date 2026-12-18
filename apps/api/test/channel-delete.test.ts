import { db, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DbEnvironmentLocales } from '../src/channels/db-ports.js';
import { provisionStoreSettings } from '../src/store-settings/provisioning.js';
import { errorOf, startCatalogApp, type CatalogApp, type Json } from './support/catalog-app.js';
import {
  MemoryPayments,
  ObservedRefunds,
  ObservedReleases,
  ORDER_TEST_PERMISSIONS,
  numbering,
  ok,
  orderWorld,
} from './support/order-fixtures.js';

/**
 * F05.6 channel deletion with migration (§8.4): AC-F05-11 (currency mismatch) and AC-F05-12
 * (orders and checkouts move, checkout prices expire, `channel_migrated` timeline entries,
 * `channel.deleted` with the counts), plus the guards and the preflight.
 */

const deps = {
  numbering: { numbering: () => Promise.resolve(numbering) },
  now: () => new Date(),
  payments: new MemoryPayments(),
  refunds: new ObservedRefunds(),
  discounts: new ObservedReleases(),
};

let app: CatalogApp;
let admin: string;
let world: ReturnType<typeof orderWorld>;
type Ref = { uuid: string; id: string };
let a: Ref;
let b: Ref;
let c: Ref;
const orders: { uuid: string; id: string }[] = [];
const checkouts: string[] = [];

const post = (url: string, body: Json = {}) => app.call(admin, 'POST', url, body);
const get = (url: string) => app.call(admin, 'GET', url);
const channelOf = async (table: 'sales_order' | 'checkout', ids: string[]) =>
  (
    await app.inEnvironment(() =>
      db.execute<{ channel_id: string; prices_expire_at: Date | null }>(
        sql`select channel_id, ${table === 'checkout' ? sql`prices_expire_at` : sql`null::timestamptz as prices_expire_at`}
          from ${sql.identifier(table)} where id in (${sql.join(
            ids.map((id) => sql`${id}::uuid`),
            sql`, `,
          )})`,
      ),
    )
  ).rows;

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'channel-delete', orders: deps });
  admin = await app.seedKey([
    ...ORDER_TEST_PERMISSIONS,
    'channels:read',
    'channels:write',
    'channels:delete',
  ]);
  world = orderWorld(app, () => admin, deps);
  await app.inEnvironment(() =>
    provisionStoreSettings(
      { storeName: 'Example Shop', timezone: 'Europe/Sarajevo', regionCode: 'eu-central' },
      new DbEnvironmentLocales(),
    ),
  );
  a = await world.channel([]);
  c = await world.channel([]);
  b = await app.seedChannel('EURB', 'EUR');
  for (let i = 0; i < 10; i += 1) {
    orders.push(await world.order(a, [{ quantity: 1, unitGross: '20.0000' }], false));
  }
  for (let i = 0; i < 2; i += 1) {
    const [row] = await app.inEnvironment(() =>
      db
        .insert(schema.checkout)
        .values({
          environment_id: app.env.id,
          channel_id: a.uuid,
          currency: 'BAM',
          prices_expire_at: new Date(Date.now() + 3_600_000),
          expires_at: new Date(Date.now() + 86_400_000),
        })
        .returning({ id: schema.checkout.id }),
    );
    checkouts.push((row as { id: string }).id);
  }
}, 240_000);
afterAll(() => app.stop());

describe('channel.delete (F05.6)', () => {
  it('reports what needs a migration target in the preflight', async () => {
    const preflight = ok<{
      blockers: { code: string; count: number }[];
      requires_migration: boolean;
      eligible_targets: string[];
    }>(await get(`/channel/${a.id}/delete-preflight`));
    expect(preflight.requires_migration).toBe(true);
    expect(preflight.blockers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'HAS_ORDERS', count: 10 }),
        expect.objectContaining({ code: 'HAS_CHECKOUTS', count: 2 }),
      ]),
    );
    expect(preflight.eligible_targets).toContain(c.id);
    expect(preflight.eligible_targets).not.toContain(b.id);
  });

  it('needs a target, the slug in production, and a target of the same currency (AC-F05-11)', async () => {
    const missing = await post(`/channel/${a.id}/delete`, { confirm_slug: 'or1' });
    expect(errorOf(missing)?.code).toBe('CHANNEL_HAS_ORDERS');
    const unconfirmed = await post(`/channel/${a.id}/delete`, { migrate_to_channel_id: c.id });
    expect(errorOf(unconfirmed)?.code).toBe('CONFIRMATION_REQUIRED');
    const mismatch = await post(`/channel/${a.id}/delete`, {
      migrate_to_channel_id: b.id,
      confirm_slug: 'or1',
    });
    expect(mismatch.status).toBe(422);
    expect(errorOf(mismatch)?.code).toBe('CHANNEL_MIGRATION_CURRENCY_MISMATCH');
  });

  it('moves orders and checkouts, then deletes the channel (AC-F05-12)', async () => {
    const result = ok<{
      status: string;
      migrated_to_channel_id: string;
      migrated_counts: { orders: number; checkouts: number };
    }>(await post(`/channel/${a.id}/delete`, { migrate_to_channel_id: c.id, confirm_slug: 'or1' }));
    expect(result).toMatchObject({
      status: 'completed',
      migrated_to_channel_id: c.id,
      migrated_counts: { orders: 10, checkouts: 2 },
    });
    const moved = await channelOf(
      'sales_order',
      orders.map((order) => order.uuid),
    );
    expect(moved.every((row) => row.channel_id === c.uuid)).toBe(true);
    const carts = await channelOf('checkout', checkouts);
    expect(carts).toHaveLength(2);
    for (const cart of carts) {
      expect(cart.channel_id).toBe(c.uuid);
      expect(new Date(cart.prices_expire_at as Date).getTime()).toBeLessThanOrEqual(Date.now());
    }
    const timeline = ok<{ items: { type: string }[] }>(
      await get(`/order/${orders[0]?.id ?? ''}/timeline`),
    ).items;
    expect(timeline.some((item) => item.type === 'channel_migrated')).toBe(true);
    expect((await get(`/channel/${a.id}`)).status).toBe(404);
    const deleted = await app.eventsOf('channel.deleted');
    expect(deleted.at(-1)?.data).toMatchObject({
      id: a.id,
      migrated_to_channel_id: c.id,
      migrated_counts: { orders: 10, checkouts: 2, transactions: 0 },
    });
  });

  it('refuses the default channel and an active one without force_deactivate', async () => {
    await app.inEnvironment(() =>
      db.execute(sql`update channel set is_default = true where id = ${c.uuid}`),
    );
    expect(errorOf(await post(`/channel/${c.id}/delete`, { confirm_slug: 'or2' }))?.code).toBe(
      'CHANNEL_IS_DEFAULT',
    );
    await app.inEnvironment(() =>
      db.execute(sql`update channel set status = 'active' where id = ${b.uuid}`),
    );
    expect(errorOf(await post(`/channel/${b.id}/delete`, { confirm_slug: 'eurb' }))?.code).toBe(
      'CHANNEL_ACTIVE',
    );
    const forced = ok<{ migrated_to_channel_id: string | null }>(
      await post(`/channel/${b.id}/delete`, { confirm_slug: 'eurb', force_deactivate: true }),
    );
    expect(forced.migrated_to_channel_id).toBeNull();
  });
});
