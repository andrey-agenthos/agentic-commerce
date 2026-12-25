import 'reflect-metadata';
import { encodePublicId, type EventEnvelope } from '@commerce/contracts';
import { closeDatabase, configureDatabase, db, newId, runInScope, schema, sql } from '@commerce/db';
import { startTestDatabase, type TestDatabase } from '@commerce/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  giftCardDeliveryConsumer,
  giftCardDeliveryOf,
  giftCardWorkOf,
} from '../src/consumers/gift-cards.js';

/**
 * F13.13 §8.11.5: which order events queue gift card issuance; §7.5: F19 message events of the
 * `gift_card.delivery` notification set the card's `delivery_status`.
 */

const envelope = (type: string, data: unknown) => ({ type, data }) as unknown as EventEnvelope;

describe('giftCardWorkOf', () => {
  it('queues a paid order and an order with a new fulfillment', () => {
    const order = newId();
    expect(giftCardWorkOf(envelope('order.paid', { id: encodePublicId('ord', order) }))).toEqual({
      orderId: order,
      kind: 'paid',
    });
    expect(
      giftCardWorkOf(
        envelope('order.fulfillment.created', {
          fulfillment: { id: 'ful_1' },
          order: { id: encodePublicId('ord', order) },
        }),
      ),
    ).toEqual({ orderId: order, kind: 'fulfilled' });
  });

  it('reads a cancelled or edited order again, so pending cards of cancelled units go', () => {
    const order = newId();
    const id = encodePublicId('ord', order);
    expect(giftCardWorkOf(envelope('order.cancelled', { id }))).toEqual({
      orderId: order,
      kind: 'paid',
    });
    expect(giftCardWorkOf(envelope('order.edited', { order_id: id }))).toEqual({
      orderId: order,
      kind: 'paid',
    });
  });

  it('reads the order again when a payment makes it fully charged, not on other updates', () => {
    const order = newId();
    const id = encodePublicId('ord', order);
    const updated = (changes: Record<string, unknown>) =>
      ({ type: 'order.updated', data: { id }, changes }) as unknown as EventEnvelope;
    expect(giftCardWorkOf(updated({ charge_status: ['partial', 'full'] }))).toEqual({
      orderId: order,
      kind: 'paid',
    });
    expect(giftCardWorkOf(updated({ charge_status: ['full', 'partial'] }))).toBe(null);
    expect(giftCardWorkOf(updated({ note: ['a', 'b'] }))).toBe(null);
  });

  it('ignores other events and malformed ids', () => {
    expect(giftCardWorkOf(envelope('order.created', { id: encodePublicId('ord', newId()) }))).toBe(
      null,
    );
    expect(giftCardWorkOf(envelope('order.paid', { id: 'x' }))).toBe(null);
    expect(giftCardWorkOf(envelope('order.fulfillment.created', { id: 'ful_1' }))).toBe(null);
  });
});

describe('giftCardDeliveryOf', () => {
  it('reads gift card delivery messages only', () => {
    const id = newId();
    const data = { message_id: encodePublicId('msg', id), notification_key: 'gift_card.delivery' };
    expect(giftCardDeliveryOf(envelope('message.delivered', data))).toMatchObject({
      messageId: id,
      to: 'sent',
    });
    expect(giftCardDeliveryOf(envelope('message.opened', data))).toBe(null);
    expect(
      giftCardDeliveryOf(envelope('message.sent', { ...data, notification_key: 'order.placed' })),
    ).toBe(null);
    expect(giftCardDeliveryOf(envelope('message.sent', { ...data, message_id: 'x' }))).toBe(null);
  });
});

const orgId = newId();
const envId = newId();
const scope = { kind: 'environment', organizationId: orgId, environmentId: envId } as const;
let database: TestDatabase;

const messageEvent = (type: string, messageId: string, extra: Record<string, unknown> = {}) =>
  ({
    id: newId(),
    type,
    schema_version: 1,
    occurred_at: '2026-12-24T10:00:00.000Z',
    organization_id: orgId,
    environment_id: envId,
    actor: { type: 'system', id: null },
    subject: { type: 'message', id: messageId },
    data: {
      message_id: encodePublicId('msg', messageId),
      notification_key: 'gift_card.delivery',
      ...extra,
    },
  }) as unknown as EventEnvelope;

const handle = (event: EventEnvelope) => giftCardDeliveryConsumer.handle(event, { scope } as never);

async function card(messageId: string | null): Promise<string> {
  const id = newId();
  await runInScope(scope, () =>
    db.insert(schema.giftCard).values({
      id,
      code_hash: Buffer.from(id),
      code_ciphertext: Buffer.from(id),
      code_last4: 'ABCD',
      currency: 'BAM',
      initial_balance_amount: '10.0000',
      current_balance_amount: '10.0000',
      source: 'manual',
      recipient_email: 'ana@example.com',
      delivery_status: 'pending',
      delivery_message_id: messageId,
      send_count: 1,
    }),
  );
  return id;
}

const stateOf = (id: string) =>
  runInScope(scope, async () => {
    const status = await db.execute<{ delivery_status: string }>(
      sql`select delivery_status from gift_card where id = ${id}::uuid`,
    );
    const entries = await db.execute<{ type: string; reason: string | null }>(
      sql`select type, reason from gift_card_event where gift_card_id = ${id}::uuid`,
    );
    return { status: status.rows[0]?.delivery_status, entries: entries.rows };
  });

beforeAll(async () => {
  database = await startTestDatabase();
  configureDatabase({ appUrl: database.appUrl, platformUrl: database.platformUrl });
  const storeId = newId();
  await runInScope({ kind: 'platform' }, () =>
    db.insert(schema.organization).values({
      id: orgId,
      name: 'Org',
      slug: 'gift-card-worker-org',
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
}, 120_000);

afterAll(async () => {
  await closeDatabase();
  await database.stop();
});

describe('gift_card_delivery consumer (F13.13 §7.5)', () => {
  it('moves the card of the message to sent, then bounced, once', async () => {
    const messageId = newId();
    const id = await card(messageId);
    await handle(messageEvent('message.sent', messageId));
    await handle(messageEvent('message.delivered', messageId));
    expect(await stateOf(id)).toEqual({ status: 'sent', entries: [] });

    const bounce = messageEvent('message.bounced', messageId, { bounce_type: 'hard' });
    await handle(bounce);
    await handle(bounce);
    // A late `delivered` does not undo the bounce.
    await handle(messageEvent('message.delivered', messageId));
    expect(await stateOf(id)).toEqual({
      status: 'bounced',
      entries: [{ type: 'delivery_failed', reason: 'hard' }],
    });
  });

  it('fails a pending card and ignores messages that are not the latest send', async () => {
    const messageId = newId();
    const id = await card(messageId);
    await handle(messageEvent('message.failed', messageId));
    expect((await stateOf(id)).status).toBe('failed');

    const other = await card(newId());
    await handle(messageEvent('message.sent', newId()));
    await handle(messageEvent('message.sent', messageId));
    expect((await stateOf(other)).status).toBe('pending');
    expect((await stateOf(id)).status).toBe('failed');
  });
});
