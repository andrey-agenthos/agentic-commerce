import { randomUUID } from 'node:crypto';
import { MemoryAbuseStore } from '@commerce/auth';
import { decodePublicId, encodePublicId } from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resolveAutomationDependencies } from '../src/automations/ports.js';
import { DiscountsModule } from '../src/discounts/discounts.module.js';
import { F19GiftCardMailer } from '../src/discounts/gift-card-mailer.js';
import type { GiftCardMail, GiftCardMailer, GiftCardMailOutcome } from '../src/discounts/ports.js';
import { insertOrder } from '../src/orders/create.js';
import { startCatalogApp, type CatalogApp, type Json } from './support/catalog-app.js';
import { numbering, ObservedReleases } from './support/order-fixtures.js';

/**
 * F13.13 part 2: delivery of gift card codes in-process through F19 (`GiftCardMailer`, notification
 * `gift_card.delivery`; the code never travels in an event): send now, scheduled `send_at`,
 * resend, F19 not configured / transient errors / failures (AC-F13-29 delivery); physical cards
 * pending until fulfillment, the expiry job (`expired` entry, `gift_card.expired`), expiry
 * reminders (`gift_card.expiring` once per reminder day) and `gift_card.export`. Every job is run
 * twice to show reruns change nothing.
 */

type Outcome = GiftCardMailOutcome['status'];

/** F19 stand-in: records every send; queues at most one message per card and send number. */
class RecordingMailer implements GiftCardMailer {
  readonly calls: (GiftCardMail & { outcome: Outcome; messageId: string | null })[] = [];
  readonly next: Outcome[] = [];
  readonly #messages = new Map<string, string>();

  send(_environmentId: string, _actor: unknown, mail: GiftCardMail): Promise<GiftCardMailOutcome> {
    const status = this.next.shift() ?? 'queued';
    let result: GiftCardMailOutcome;
    if (status === 'queued') {
      const key = `${mail.giftCardId}:${String(mail.attempt)}`;
      const messageId = this.#messages.get(key) ?? randomUUID();
      this.#messages.set(key, messageId);
      result = { status, messageId };
    } else if (status === 'not_configured') result = { status };
    else result = { status, error: 'provider_down' };
    this.calls.push({
      ...mail,
      outcome: status,
      messageId: 'messageId' in result ? result.messageId : null,
    });
    return Promise.resolve(result);
  }
}

let app: CatalogApp;
let admin: string;
let exporter: string;
let channel: { id: string; uuid: string };
const mailer = new RecordingMailer();
const DAY = 86_400_000;
const deps = {
  numbering: { numbering: () => Promise.resolve(numbering) },
  now: () => new Date(),
  discounts: new ObservedReleases(),
};

type Card = {
  id: string;
  code: string;
  status: string;
  delivery_status: string;
  current_balance: string;
};

const module = () => app.app.get(DiscountsModule, { strict: false });
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T>(result: { status: number; body: Json }, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};
const call = (method: 'GET' | 'POST' | 'PATCH', url: string, body?: Json) =>
  app.call(admin, method, url, body);
const issue = async (body: Json = {}): Promise<Card> =>
  ok<Card>(
    await call('POST', '/gift-card', { currency: 'BAM', initial_balance: '100.00', ...body }),
    201,
  );
const uuidOf = (id: string) => decodePublicId('gc', id) as string;

/** The queued emails of a card, oldest first. */
const sendsOf = (cardId: string) =>
  mailer.calls.filter((mail) => mail.giftCardId === uuidOf(cardId) && mail.outcome === 'queued');
const callsOf = (cardId: string) =>
  mailer.calls.filter((mail) => mail.giftCardId === uuidOf(cardId));

async function eventsFor(type: string, cardId: string) {
  const rows = await app.eventsOf(type);
  return rows
    .sort((a, b) => a.subject_sequence - b.subject_sequence)
    .map((row) => row.data as Record<string, unknown>)
    .filter((data) => data['gift_card_id'] === cardId);
}

const cardRow = async (id: string) => {
  const [row] = await app.inEnvironment(() =>
    db
      .select()
      .from(schema.giftCard)
      .where(sql`${schema.giftCard.id} = ${uuidOf(id)}`),
  );
  if (!row) throw new Error('no card');
  return row;
};

const ledgerTypes = async (id: string) =>
  (
    await app.inEnvironment(() =>
      db.execute<{ type: string }>(
        sql`select type from gift_card_event where gift_card_id = ${uuidOf(id)} order by occurred_at, id`,
      ),
    )
  ).rows.map((row) => row.type);

beforeAll(async () => {
  app = await startCatalogApp({
    slug: 'gift-card-delivery',
    orders: deps,
    discounts: { abuse: new MemoryAbuseStore(), balanceCheckFloorMs: 0, giftCardMailer: mailer },
  });
  channel = await app.seedChannel('GCD', 'BAM');
  admin = await app.seedKey([
    'gift_cards:read',
    'gift_cards:write',
    'gift_cards:reveal_code',
    'gift_cards:export',
    'analytics:read',
  ]);
  exporter = await app.seedKey(['gift_cards:read', 'gift_cards:export']);
}, 240_000);

afterAll(async () => {
  await app.stop();
});

describe('delivery (§7.5, F19 gift_card.delivery in-process)', () => {
  it('emails the code to the recipient at once, never twice, and resends on request', async () => {
    const card = await issue({ recipient_email: 'ana@example.com', recipient_name: 'Ana' });
    expect(card.delivery_status).toBe('pending');
    const sent = sendsOf(card.id);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      attempt: 1,
      email: 'ana@example.com',
      giftCard: {
        code: card.code,
        initial_balance: '100.0000',
        currency: 'BAM',
        recipient_name: 'Ana',
      },
    });
    let row = await cardRow(card.id);
    expect(row).toMatchObject({
      delivery_message_id: sent[0]?.messageId,
      send_count: 1,
      delivery_status: 'pending',
    });
    // The code is in no event.
    const issued = await eventsFor('gift_card.issued', card.id);
    expect(JSON.stringify(issued)).not.toContain(card.code);
    // The delivery job finds nothing left to send.
    expect(await module().giftCardDelivery().tick()).toBe(0);
    expect(sendsOf(card.id)).toHaveLength(1);

    const resent = ok<{ queued: boolean; outcome: string; gift_card: Card }>(
      await call('POST', `/gift-card/${card.id}/resend`, {
        email: 'ana.new@example.com',
        channel_id: channel.id,
      }),
    );
    expect(resent).toMatchObject({ queued: true, outcome: 'queued' });
    const all = sendsOf(card.id);
    expect(all).toHaveLength(2);
    expect(all[1]).toMatchObject({
      attempt: 2,
      email: 'ana.new@example.com',
      channelId: channel.uuid,
      locale: 'en',
    });
    row = await cardRow(card.id);
    expect(row).toMatchObject({
      recipient_email: 'ana.new@example.com',
      send_count: 2,
      delivery_message_id: all[1]?.messageId,
    });
    expect(await ledgerTypes(card.id)).toEqual(
      expect.arrayContaining(['issued', 'sent_to_customer', 'resent']),
    );
  });

  it('waits for send_at, then the job sends once (AC-F13-29)', async () => {
    const sendAt = new Date(Date.now() + 2 * DAY);
    const card = await issue({
      recipient_email: 'later@example.com',
      send_at: sendAt.toISOString(),
    });
    expect(card.delivery_status).toBe('scheduled');
    expect(callsOf(card.id)).toHaveLength(0);
    const job = module().giftCardDelivery();
    await job.tick(new Date(Date.now() + DAY));
    expect(callsOf(card.id)).toHaveLength(0);
    const after = new Date(sendAt.getTime() + 1000);
    expect(await job.tick(after)).toBeGreaterThanOrEqual(1);
    expect(await job.tick(after)).toBe(0);
    const sent = sendsOf(card.id);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ attempt: 1, email: 'later@example.com' });
    expect((await cardRow(card.id)).delivery_status).toBe('pending');
  });

  it('keeps the card pending while F19 is not configured and retries transient errors', async () => {
    mailer.next.push('not_configured');
    const card = await issue({ recipient_email: 'wait@example.com' });
    expect(card.delivery_status).toBe('pending');
    let row = await cardRow(card.id);
    expect(row).toMatchObject({ send_count: 0, delivery_message_id: null });
    expect(row.delivery_retry_at).not.toBeNull();
    expect(await ledgerTypes(card.id)).not.toContain('sent_to_customer');
    const job = module().giftCardDelivery();
    // Not before the retry time.
    expect(await job.tick()).toBe(0);
    expect(callsOf(card.id)).toHaveLength(1);

    // A transient error: retried with backoff, same send number (no second message).
    mailer.next.push('retry');
    const retryAt = new Date((row.delivery_retry_at as Date).getTime() + 1000);
    await job.tick(retryAt);
    row = await cardRow(card.id);
    expect(row).toMatchObject({ delivery_status: 'pending', delivery_attempts: 1, send_count: 0 });
    const later = new Date((row.delivery_retry_at as Date).getTime() + 1000);
    expect(await job.tick(later)).toBeGreaterThanOrEqual(1);
    expect(await job.tick(later)).toBe(0);
    expect(callsOf(card.id).map((mail) => [mail.attempt, mail.outcome])).toEqual([
      [1, 'not_configured'],
      [1, 'retry'],
      [1, 'queued'],
    ]);
    row = await cardRow(card.id);
    expect(row).toMatchObject({ send_count: 1, delivery_attempts: 0, delivery_retry_at: null });
    expect(row.delivery_message_id).not.toBeNull();
  });

  it('marks the card failed when F19 refuses the address, and resend reports the outcome', async () => {
    mailer.next.push('failed');
    const card = await issue({ recipient_email: 'broken@example.com' });
    expect(card.delivery_status).toBe('failed');
    expect(await ledgerTypes(card.id)).toContain('delivery_failed');
    expect(await module().giftCardDelivery().tick()).toBe(0);

    mailer.next.push('not_configured');
    const waiting = ok<{ queued: boolean; outcome: string; gift_card: Card }>(
      await call('POST', `/gift-card/${card.id}/resend`, {}),
    );
    expect(waiting).toMatchObject({ queued: false, outcome: 'not_configured' });
    expect(waiting.gift_card.delivery_status).toBe('pending');
  });

  it('leaves a card unsent with send_now false and refuses resending an inactive card', async () => {
    const quiet = await issue({ recipient_email: 'quiet@example.com', send_now: false });
    expect(quiet.delivery_status).toBe('not_required');
    expect(await module().giftCardDelivery().tick()).toBe(0);
    expect(callsOf(quiet.id)).toHaveLength(0);

    const nobody = await issue();
    const refused = await call('POST', `/gift-card/${nobody.id}/resend`, {});
    expect(refused.status).toBe(422);
    ok(await call('POST', `/gift-card/${quiet.id}/deactivate`, { reason: 'lost' }));
    const inactive = await call('POST', `/gift-card/${quiet.id}/resend`, {});
    expect(inactive.status).toBe(409);
  });

  it('sends cards created without the job (refund cards) on the next run', async () => {
    const card = await issue({ recipient_email: 'refund@example.com', send_now: false });
    // As `gift_card.issue_for_refund` leaves them: pending and never sent.
    await app.inEnvironment(() =>
      db.execute(
        sql`update gift_card set delivery_status = 'pending' where id = ${uuidOf(card.id)}`,
      ),
    );
    const job = module().giftCardDelivery();
    expect(await job.tick()).toBeGreaterThanOrEqual(1);
    expect(await job.tick()).toBe(0);
    expect(sendsOf(card.id)).toHaveLength(1);
  });
});

describe('F19 adapter (F19GiftCardMailer)', () => {
  it('queues the gift_card.delivery notification once per card and send number', async () => {
    const real = new F19GiftCardMailer(resolveAutomationDependencies());
    const giftCardId = randomUUID();
    const mail: GiftCardMail = {
      giftCardId,
      attempt: 1,
      email: 'f19@example.com',
      customerId: null,
      channelId: channel.uuid,
      locale: 'en',
      giftCard: {
        code: 'GIFT-TEST-WXYZ',
        last4: 'WXYZ',
        balance: '25.0000',
        initial_balance: '25.0000',
        currency: 'BAM',
        expires_on: null,
        recipient_name: null,
        sender_name: 'Marko',
        message: null,
        redeem_url: null,
      },
    };
    const actor = {
      requestId: 'req_test',
      principal: { actor: { type: 'system' as const, id: null } },
    };
    const first = await app.inEnvironment(() => real.send(app.env.id, actor, mail));
    expect(first.status).toBe('queued');
    const again = await app.inEnvironment(() => real.send(app.env.id, actor, mail));
    expect(again).toEqual(first);
    const messageId = first.status === 'queued' ? first.messageId : '';
    const [message] = await app.inEnvironment(() =>
      db
        .select()
        .from(schema.message)
        .where(sql`${schema.message.id} = ${messageId}::uuid`),
    );
    expect(message).toMatchObject({
      notification_key: 'gift_card.delivery',
      source_type: 'notification',
      message_class: 'transactional',
    });
  });
});

describe('purchased cards (§8.11.5)', () => {
  async function paidOrder(lines: { gross: string; quantity: number; shipped: boolean }[]) {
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
          channelCode: 'GCD',
          currency: 'BAM',
          customerEmail: 'buyer@example.com',
          lines: lines.map((line, index) => ({
            productName: 'Gift card',
            productTypeKind: 'gift_card' as const,
            isShippingRequired: line.shipped,
            quantity: line.quantity,
            unitPriceGross: line.gross,
            unitPriceNet: line.gross,
            sku: `GCD-${String(index)}`,
          })),
        },
      );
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
        .where(sql`${schema.giftCard.source_order_id} = ${orderId}::uuid`)
        .orderBy(schema.giftCard.created_at, schema.giftCard.id),
    );

  it('sends an e-card bought without a recipient to the buyer', async () => {
    const orderId = await paidOrder([{ gross: '20.0000', quantity: 1, shipped: false }]);
    await queue(orderId, 'paid');
    expect(await module().giftCardPurchases().tick()).toBe(1);
    const [card] = await cardsOf(orderId);
    expect(card).toMatchObject({ status: 'active', delivery_status: 'pending', send_count: 1 });
    const sent = sendsOf(encodePublicId('gc', card?.id ?? ''));
    expect(sent).toHaveLength(1);
    expect(sent[0]?.email).toBe('buyer@example.com');
  });

  it('keeps physical cards pending until their units are fulfilled', async () => {
    const orderId = await paidOrder([{ gross: '50.0000', quantity: 2, shipped: true }]);
    await queue(orderId, 'paid');
    const job = module().giftCardPurchases();
    expect(await job.tick()).toBe(2);
    let cards = await cardsOf(orderId);
    expect(cards.map((card) => [card.status, card.delivery_status])).toEqual([
      ['pending', 'not_required'],
      ['pending', 'not_required'],
    ]);
    // A pending card cannot pay.
    expect(cards.every((card) => card.activated_at === null)).toBe(true);

    await app.inEnvironment(() =>
      db.execute(
        sql`update order_line set quantity_fulfilled = 1 where order_id = ${orderId}::uuid`,
      ),
    );
    await queue(orderId, 'fulfilled');
    expect(await job.tick()).toBe(1);
    cards = await cardsOf(orderId);
    expect(cards.map((card) => card.status)).toEqual(['active', 'pending']);

    // The second fulfillment activates the other card; a rerun changes nothing.
    await app.inEnvironment(async () => {
      await db.execute(
        sql`update order_line set quantity_fulfilled = 2 where order_id = ${orderId}::uuid`,
      );
      await db.execute(
        sql`update gift_card_order_work set processed_at = null where order_id = ${orderId}::uuid`,
      );
    });
    expect(await job.tick()).toBe(1);
    await app.inEnvironment(() =>
      db.execute(
        sql`update gift_card_order_work set processed_at = null where order_id = ${orderId}::uuid`,
      ),
    );
    expect(await job.tick()).toBe(0);
    cards = await cardsOf(orderId);
    expect(cards.map((card) => card.status)).toEqual(['active', 'active']);
    expect(sendsOf(encodePublicId('gc', cards[0]?.id ?? ''))).toHaveLength(0);
    const activated = await app.eventsOf('gift_card.activated');
    expect(
      activated.filter((row) =>
        cards.some((card) => (row.data as { id?: string }).id === encodePublicId('gc', card.id)),
      ),
    ).toHaveLength(2);
  });

  it('issues nothing when an unpaid order is edited or cancelled', async () => {
    const orderId = await paidOrder([
      { gross: '50.0000', quantity: 1, shipped: true },
      { gross: '20.0000', quantity: 1, shipped: false },
    ]);
    await app.inEnvironment(() =>
      db.execute(sql`update sales_order set paid_at = null where id = ${orderId}::uuid`),
    );
    // order.edited / order.cancelled queue `paid` work for the re-check.
    await queue(orderId, 'paid');
    expect(await module().giftCardPurchases().tick()).toBe(0);
    expect(await cardsOf(orderId)).toEqual([]);
  });

  it('deactivates the pending cards of cancelled units, never an active one (§7.4)', async () => {
    const orderId = await paidOrder([{ gross: '50.0000', quantity: 3, shipped: true }]);
    await queue(orderId, 'paid');
    const job = module().giftCardPurchases();
    expect(await job.tick()).toBe(3);
    const requeue = (change: ReturnType<typeof sql>) =>
      app.inEnvironment(async () => {
        await db.execute(change);
        await db.execute(
          sql`update gift_card_order_work set processed_at = null where order_id = ${orderId}::uuid`,
        );
      });
    await requeue(
      sql`update order_line set quantity_fulfilled = 1 where order_id = ${orderId}::uuid`,
    );
    await queue(orderId, 'fulfilled');
    expect(await job.tick()).toBe(1);

    // An edit cancels one unit: the newest pending card goes.
    await requeue(
      sql`update order_line set quantity_cancelled = 1 where order_id = ${orderId}::uuid`,
    );
    expect(await job.tick()).toBe(1);
    let cards = await cardsOf(orderId);
    expect(cards.map((card) => [card.status, card.deactivation_reason])).toEqual([
      ['active', null],
      ['pending', null],
      ['deactivated', 'order_line_cancelled'],
    ]);

    // The order is cancelled: the last pending card goes, the shipped (active) one stays.
    await requeue(sql`update sales_order set status = 'cancelled' where id = ${orderId}::uuid`);
    await app.inEnvironment(() =>
      db.execute(
        sql`update order_line set quantity_cancelled = 2 where order_id = ${orderId}::uuid`,
      ),
    );
    expect(await job.tick()).toBe(1);
    cards = await cardsOf(orderId);
    expect(cards.map((card) => [card.status, card.deactivation_reason])).toEqual([
      ['active', null],
      ['deactivated', 'order_cancelled'],
      ['deactivated', 'order_line_cancelled'],
    ]);
    const deactivated = await app.eventsOf('gift_card.deactivated');
    expect(
      deactivated.filter((row) =>
        cards.some((card) => (row.data as { id?: string }).id === encodePublicId('gc', card.id)),
      ),
    ).toHaveLength(2);
    // Nothing more on a rerun.
    await requeue(sql`select 1`);
    expect(await job.tick()).toBe(0);
  });

  const rerun = (orderId: string, change: ReturnType<typeof sql>) =>
    app.inEnvironment(async () => {
      await db.execute(change);
      await db.execute(
        sql`update gift_card_order_work set processed_at = null where order_id = ${orderId}::uuid`,
      );
    });

  it('issues a card an edit added only once the difference is paid', async () => {
    const orderId = await paidOrder([{ gross: '50.0000', quantity: 1, shipped: true }]);
    await queue(orderId, 'paid');
    const job = module().giftCardPurchases();
    expect(await job.tick()).toBe(1);
    // The edit adds a unit: 50 BAM due, the order is partly charged (order.edited re-queues).
    await rerun(orderId, sql`update order_line set quantity = 2 where order_id = ${orderId}::uuid`);
    await rerun(
      orderId,
      sql`update sales_order set charge_status = 'partial', amount_due = 50 where id = ${orderId}::uuid`,
    );
    expect(await job.tick()).toBe(0);
    expect(await cardsOf(orderId)).toHaveLength(1);
    // The difference is paid (order.updated with charge_status full re-queues).
    await rerun(
      orderId,
      sql`update sales_order set charge_status = 'full', amount_due = 0 where id = ${orderId}::uuid`,
    );
    expect(await job.tick()).toBe(1);
    expect((await cardsOf(orderId)).map((card) => card.status)).toEqual(['pending', 'pending']);
  });

  it('gives a unit added back after a cancellation a new card', async () => {
    const orderId = await paidOrder([{ gross: '50.0000', quantity: 2, shipped: true }]);
    await queue(orderId, 'paid');
    const job = module().giftCardPurchases();
    expect(await job.tick()).toBe(2);
    await rerun(
      orderId,
      sql`update order_line set quantity_cancelled = 1 where order_id = ${orderId}::uuid`,
    );
    expect(await job.tick()).toBe(1);
    await rerun(
      orderId,
      sql`update order_line set quantity_cancelled = 0 where order_id = ${orderId}::uuid`,
    );
    expect(await job.tick()).toBe(1);
    const cards = await cardsOf(orderId);
    expect(cards.filter((card) => card.status === 'pending')).toHaveLength(2);
    expect(cards.filter((card) => card.status === 'deactivated')).toHaveLength(1);
    // Nothing more on a rerun.
    await rerun(orderId, sql`select 1`);
    expect(await job.tick()).toBe(0);
  });
});

describe('expiry and reminders (§7.4, §8.12.1)', () => {
  it('reminds once per reminder day, again for a new expiry', async () => {
    const at = new Date();
    const card = await issue({
      expires_at: new Date(at.getTime() + 20 * DAY).toISOString(),
      is_promotional: true,
    });
    const job = module().giftCardExpiry();
    // Inside the 30-day window: the 30-day reminder, once.
    expect((await job.tick(at)).reminded).toBeGreaterThanOrEqual(1);
    await job.tick(at);
    let reminders = await eventsFor('gift_card.expiring', card.id);
    expect(reminders).toHaveLength(1);
    expect(reminders[0]).toMatchObject({ reminder_days: 30, days_left: 20, balance: '100.0000' });

    // 14 days later the 7-day reminder.
    const later = new Date(at.getTime() + 14 * DAY);
    await job.tick(later);
    await job.tick(later);
    reminders = await eventsFor('gift_card.expiring', card.id);
    expect(reminders.map((row) => row['reminder_days'])).toEqual([30, 7]);

    // A new expiry starts again: within 7 days straight away the 7-day one only.
    ok(
      await call('PATCH', `/gift-card/${card.id}`, {
        expires_at: new Date(later.getTime() + 5 * DAY).toISOString(),
      }),
    );
    await job.tick(later);
    reminders = await eventsFor('gift_card.expiring', card.id);
    expect(reminders.map((row) => row['reminder_days'])).toEqual([30, 7, 7]);
  });

  it('expires a card past its expiry and forfeits its balance, once', async () => {
    const at = new Date();
    const card = await issue({
      expires_at: new Date(at.getTime() + DAY).toISOString(),
      is_promotional: true,
    });
    const job = module().giftCardExpiry();
    const after = new Date(at.getTime() + 2 * DAY);
    expect((await job.tick(after)).expired).toBeGreaterThanOrEqual(1);
    await job.tick(after);
    const row = await cardRow(card.id);
    expect(row).toMatchObject({ status: 'expired', current_balance_amount: '0.0000' });
    expect((await ledgerTypes(card.id)).filter((type) => type === 'expired')).toHaveLength(1);
    const expired = await eventsFor('gift_card.expired', card.id);
    expect(expired).toHaveLength(1);
    expect(expired[0]).toMatchObject({ forfeited_balance: '100.0000', currency: 'BAM' });
    // The forfeited balance shows in the liability report as realized breakage.
    const report = ok<{ rows: { expired_amount: string }[] }>(
      await app.call(
        admin,
        'GET',
        `/gift-card-liability?as_of=${encodeURIComponent(after.toISOString())}`,
      ),
    );
    expect(report.rows.some((r) => Number(r.expired_amount) >= 100)).toBe(true);
  });
});

describe('export (§9.4 gift_card.export)', () => {
  it('exports the filtered cards as CSV, codes only with the reveal permission', async () => {
    const one = await issue({ tags: ['export-test'], initial_balance: '11.00' });
    const two = await issue({ tags: ['export-test'], initial_balance: '22.00' });
    const filter = { tag: { eq: 'export-test' } };
    const masked = ok<{ row_count: number; content: string; file_name: string }>(
      await app.call(exporter, 'POST', '/gift-card/export', { filter }),
    );
    expect(masked.row_count).toBe(2);
    const lines = masked.content.trim().split('\r\n');
    expect(lines[0]).toMatch(/^id,code,currency,initial_balance,current_balance,status/);
    expect(lines[1]).toContain(one.id);
    expect(lines[1]).toContain('••••');
    expect(lines[1]).not.toContain(one.code);
    expect(masked.file_name).toMatch(/^gift-cards-\d{4}-\d{2}-\d{2}\.csv$/);

    const denied = await app.call(exporter, 'POST', '/gift-card/export', {
      filter,
      include_codes: true,
    });
    expect(denied.status).toBe(403);

    const full = ok<{ row_count: number; content: string }>(
      await call('POST', '/gift-card/export', { ids: [one.id, two.id], include_codes: true }),
    );
    expect(full.row_count).toBe(2);
    expect(full.content).toContain(one.code);
    expect(full.content).toContain(two.code);
    expect(await ledgerTypes(one.id)).toContain('code_revealed');
  });
});
