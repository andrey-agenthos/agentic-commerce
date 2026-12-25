import { MemoryAbuseStore } from '@commerce/auth';
import { encodePublicId } from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DiscountsModule } from '../src/discounts/discounts.module.js';
import { insertOrder } from '../src/orders/create.js';
import { startCatalogApp, type CatalogApp } from './support/catalog-app.js';
import { numbering, ObservedReleases } from './support/order-fixtures.js';

/**
 * F13.13 §8.11.5 purchase issuance: a paid order with gift-card lines gets one active card per
 * unit (amount = gross unit price, recipient from the line's `metadata.gift_card`), once however
 * often the job runs; with `gift_card_issue_on = fulfillment` only fulfilled units get cards.
 * The order lines are fixtures as F18 stores them once checkout passes the line kind and metadata.
 */

let app: CatalogApp;
let channel: { id: string; uuid: string };
const deps = {
  numbering: { numbering: () => Promise.resolve(numbering) },
  now: () => new Date(),
  discounts: new ObservedReleases(),
};

const job = () => app.app.get(DiscountsModule, { strict: false }).giftCardPurchases();

async function paidOrder(lines: { gross: string; quantity: number; gift?: object | null }[]) {
  return app.inEnvironment(async () => {
    const placed = await insertOrder(
      deps,
      {
        requestId: 'req_test',
        principal: { actor: { type: 'system', id: null } },
        environmentId: app.env.id,
        environmentKind: 'production',
      },
      {
        channelId: channel.uuid,
        channelCode: 'GCP',
        currency: 'BAM',
        customerEmail: 'buyer@example.com',
        lines: lines.map((line, index) => ({
          productName: line.gift === undefined ? 'Tee' : 'Gift card',
          ...(line.gift === undefined ? {} : { productTypeKind: 'gift_card' as const }),
          isShippingRequired: line.gift === undefined,
          quantity: line.quantity,
          unitPriceGross: line.gross,
          unitPriceNet: line.gross,
          sku: `GCP-${String(index)}`,
        })),
      },
    );
    for (const [index, line] of lines.entries()) {
      if (line.gift === undefined) continue;
      await db.execute(sql`
        update order_line set is_gift_card = true,
               metadata = ${JSON.stringify(line.gift ? { gift_card: line.gift } : {})}::jsonb
         where order_id = ${placed.id} and sort = ${index}`);
    }
    await db.execute(
      sql`update sales_order set paid_at = now(), charge_status = 'full', amount_due = 0
        where id = ${placed.id}`,
    );
    return placed.id;
  });
}

const queue = (orderId: string, kind: 'paid' | 'fulfilled') =>
  app.inEnvironment(() =>
    db.execute(sql`insert into gift_card_order_work (id, order_id, kind)
      values (gen_random_uuid(), ${orderId}::uuid, ${kind}) on conflict do nothing`),
  );

const cardsOf = (orderId: string) =>
  app.inEnvironment(() =>
    db
      .select()
      .from(schema.giftCard)
      .where(sql`${schema.giftCard.source_order_id} = ${orderId}::uuid`),
  );

beforeAll(async () => {
  app = await startCatalogApp({
    slug: 'gift-card-purchases',
    orders: deps,
    discounts: { abuse: new MemoryAbuseStore(), balanceCheckFloorMs: 0 },
  });
  const made = await app.seedChannel('GCP', 'BAM');
  channel = { id: made.id, uuid: made.uuid };
}, 240_000);

afterAll(async () => {
  await app.stop();
});

describe('F13.13 gift card purchase issuance', () => {
  it('issues one card per unit at payment, once, with the recipient of the line', async () => {
    const orderId = await paidOrder([
      { gross: '50.0000', quantity: 1 },
      {
        gross: '100.0000',
        quantity: 2,
        gift: {
          recipient_name: 'Anna',
          recipient_email: 'anna@example.com',
          sender_name: 'Jan',
          message: 'Sretan rođendan!',
        },
      },
      { gross: '25.0000', quantity: 1, gift: null },
    ]);
    await queue(orderId, 'paid');
    expect(await job().tick()).toBe(3);
    await queue(orderId, 'paid');
    await app.inEnvironment(() =>
      db.execute(
        sql`update gift_card_order_work set processed_at = null where order_id = ${orderId}::uuid`,
      ),
    );
    expect(await job().tick()).toBe(0);

    const cards = await cardsOf(orderId);
    expect(cards).toHaveLength(3);
    expect(cards.every((card) => card.source === 'purchase' && card.status === 'active')).toBe(
      true,
    );
    const toAnna = cards.filter((card) => card.recipient_email === 'anna@example.com');
    expect(toAnna.map((card) => card.initial_balance_amount)).toEqual(['100.0000', '100.0000']);
    expect(toAnna[0]).toMatchObject({
      recipient_name: 'Anna',
      sender_name: 'Jan',
      personal_message: 'Sretan rođendan!',
      delivery_status: 'pending',
      bought_in_channel_id: channel.uuid,
      issued_to_email: 'buyer@example.com',
    });
    // Without a recipient the code goes to the buyer (§8.11.5, F13.13 part 2).
    const own = cards.find((card) => card.recipient_email === null);
    expect(own).toMatchObject({
      current_balance_amount: '25.0000',
      delivery_status: 'pending',
      send_count: 1,
    });
    const issued = (await app.eventsOf('gift_card.issued')).filter((row) =>
      cards.some((card) => (row.data as { id?: string }).id === encodePublicId('gc', card.id)),
    );
    expect(issued).toHaveLength(3);
  });

  it('issues an open-amount card at the amount the shopper entered (F13 §28)', async () => {
    // The gross differs from the entered amount only to show which one the card takes.
    const orderId = await paidOrder([
      { gross: '92.2500', quantity: 1, gift: { amount: '75.00', recipient_name: 'Ana' } },
      { gross: '40.0000', quantity: 1, gift: { recipient_name: 'Ivo' } },
    ]);
    await queue(orderId, 'paid');
    expect(await job().tick()).toBe(2);
    const cards = await cardsOf(orderId);
    expect(
      cards
        .map((card) => [card.recipient_name, card.initial_balance_amount])
        .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
    ).toEqual([
      ['Ana', '75.0000'],
      ['Ivo', '40.0000'],
    ]);
  });

  it('waits for fulfillment when the store issues on fulfillment', async () => {
    await app.inEnvironment(() =>
      db.execute(sql`update discount_settings set gift_card_issue_on = 'fulfillment'`),
    );
    const orderId = await paidOrder([{ gross: '30.0000', quantity: 2, gift: {} }]);
    await queue(orderId, 'paid');
    expect(await job().tick()).toBe(0);
    await app.inEnvironment(() =>
      db.execute(
        sql`update order_line set quantity_fulfilled = 1 where order_id = ${orderId}::uuid`,
      ),
    );
    await queue(orderId, 'fulfilled');
    expect(await job().tick()).toBe(1);
    expect(await cardsOf(orderId)).toHaveLength(1);
  });
});
