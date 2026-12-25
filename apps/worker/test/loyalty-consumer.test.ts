import 'reflect-metadata';
import { encodePublicId, type EventEnvelope } from '@commerce/contracts';
import { configureDatabase, closeDatabase, db, newId, runInScope, schema, sql } from '@commerce/db';
import { startTestDatabase, type TestDatabase } from '@commerce/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loyaltyEnrollmentConsumer } from '../src/consumers/loyalty.js';

/** F20.1 BR-F20-03 / BR-F20-06: customer events enroll and close loyalty members; F20.3: order events are queued. */

const orgId = newId();
const envId = newId();
const scope = { kind: 'environment', organizationId: orgId, environmentId: envId } as const;
let database: TestDatabase;

function customerEvent(type: string, id: string, data: Record<string, unknown>): EventEnvelope {
  return {
    id: newId(),
    type,
    schema_version: 1,
    occurred_at: '2026-12-20T10:00:00.000Z',
    organization_id: orgId,
    environment_id: envId,
    actor: { type: 'system', id: null },
    subject: { type: 'customer', id },
    data: { id: encodePublicId('cus', id), ...data },
  } as unknown as EventEnvelope;
}

const handle = (envelope: EventEnvelope) =>
  loyaltyEnrollmentConsumer.handle(envelope, { scope } as never);

const members = () =>
  runInScope(
    scope,
    async () =>
      (
        await db.execute<{ customer_id: string; status: string }>(
          sql`select customer_id, status from loyalty_member order by created_at`,
        )
      ).rows,
  );

async function customer(guest: boolean): Promise<string> {
  const id = newId();
  await runInScope(scope, () =>
    db.execute(
      sql`insert into customer (id, email, is_guest_profile) values (${id}, ${`${id}@example.com`}, ${guest})`,
    ),
  );
  return id;
}

beforeAll(async () => {
  database = await startTestDatabase();
  configureDatabase({ appUrl: database.appUrl, platformUrl: database.platformUrl });
  const storeId = newId();
  await runInScope({ kind: 'platform' }, () =>
    db.insert(schema.organization).values({
      id: orgId,
      name: 'Org',
      slug: 'loyalty-worker-org',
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

describe('loyalty enrollment by customer events (F20.1)', () => {
  it('enrolls registered customers of an active automatic program and closes deleted ones', async () => {
    const early = await customer(false);
    // No program yet: nothing happens.
    await handle(
      customerEvent('customer.created', early, { is_guest_profile: false, status: 'active' }),
    );
    expect(await members()).toEqual([]);

    await runInScope(scope, () =>
      db.insert(schema.loyaltyProgram).values({
        id: newId(),
        name: 'Club',
        status: 'active',
        liability_currency: 'BAM',
        liability_point_value_amount: '0.01',
      }),
    );
    const guest = await customer(true);
    await handle(
      customerEvent('customer.created', guest, { is_guest_profile: true, status: 'active' }),
    );
    const person = await customer(false);
    await handle(
      customerEvent('customer.created', person, { is_guest_profile: false, status: 'active' }),
    );
    // A guest converted to an account is enrolled by the update; a repeat changes nothing.
    await handle(
      customerEvent('customer.updated', guest, { is_guest_profile: false, status: 'active' }),
    );
    await handle(
      customerEvent('customer.updated', guest, { is_guest_profile: false, status: 'active' }),
    );
    expect((await members()).map((row) => row.customer_id)).toEqual([person, guest]);

    await handle(customerEvent('customer.deleted', person, { email: 'x@example.com' }));
    expect((await members()).find((row) => row.customer_id === person)?.status).toBe('closed');
    const emitted = await runInScope(
      scope,
      async () =>
        (
          await db.execute<{ type: string }>(
            sql`select type from domain_event where type like 'loyalty.member.%' order by occurred_at`,
          )
        ).rows,
    );
    expect(emitted.map((row) => row.type).sort()).toEqual([
      'loyalty.member.closed',
      'loyalty.member.enrolled',
      'loyalty.member.enrolled',
    ]);
  });
});

describe('loyalty birth date changes (F20.4 E11)', () => {
  it('stamps birth_date_changed_at when the birth date of a member changes', async () => {
    const person = await customer(false);
    await handle(
      customerEvent('customer.created', person, { is_guest_profile: false, status: 'active' }),
    );
    const changedAt = () =>
      runInScope(
        scope,
        async () =>
          (
            await db.execute<{ birth_date_changed_at: Date | string | null }>(
              sql`select birth_date_changed_at from loyalty_member where customer_id = ${person}`,
            )
          ).rows[0]?.birth_date_changed_at ?? null,
      );
    await handle({
      ...customerEvent('customer.updated', person, { is_guest_profile: false, status: 'active' }),
      changes: { first_name: ['A', 'B'] },
    });
    expect(await changedAt()).toBeNull();
    await handle({
      ...customerEvent('customer.updated', person, { is_guest_profile: false, status: 'active' }),
      changes: { birth_date: [null, '1990-06-15'] },
    });
    expect(new Date(String(await changedAt())).toISOString()).toBe('2026-12-20T10:00:00.000Z');
  });
});

describe('loyalty order work (F20.3)', () => {
  it('queues each order event once for the points job', async () => {
    const orderId = newId();
    const event = (type: string, data: Record<string, unknown>) =>
      ({
        ...customerEvent(type, orderId, {}),
        subject: { type: 'order', id: orderId },
        data,
      }) as EventEnvelope;
    const ord = encodePublicId('ord', orderId);
    await handle(event('order.paid', { id: ord }));
    await handle(event('order.paid', { id: ord }));
    await handle(event('order.refunded', { order: { id: ord }, refund: { id: 'rfd_1' } }));
    await handle(
      event('order.fulfillment.delivered', { order: { id: ord }, fulfillment: { id: 'ful_1' } }),
    );
    // Only an edit of the lines matters to the points (E9); each edit once.
    await handle(event('order.updated', { id: ord }));
    const edit = { ...event('order.updated', { id: ord }), changes: { lines: [[], []] } };
    await handle(edit);
    await handle(edit);
    const rows = await runInScope(
      scope,
      async () =>
        (
          await db.execute<{ kind: string; ref: string }>(
            sql`select kind, ref from loyalty_order_work where order_id = ${orderId} order by kind`,
          )
        ).rows,
    );
    expect(rows).toEqual([
      { kind: 'delivered', ref: 'ful_1' },
      { kind: 'edited', ref: edit.id },
      { kind: 'paid', ref: 'paid' },
      { kind: 'refunded', ref: 'rfd_1' },
    ]);
  });

  it('queues eligible published reviews and removals (F20.4)', async () => {
    const reviewId = newId();
    const rev = encodePublicId('rev', reviewId);
    const event = (type: string, data: Record<string, unknown>) =>
      ({
        ...customerEvent(type, reviewId, {}),
        subject: { type: 'review', id: reviewId },
        data,
      }) as EventEnvelope;
    const review = {
      id: rev,
      customer_id: encodePublicId('cus', newId()),
      rating: 4,
      body: 'Odlična patika.',
      is_verified_purchase: true,
      media: [{ id: 'med_1' }],
    };
    await handle(event('review.published', { ...review, incentive_eligible: false }));
    await handle(event('review.published', { ...review, incentive_eligible: true }));
    await handle(event('review.published', { ...review, incentive_eligible: true }));
    await handle(event('review.deleted', { id: rev, product_id: 'prd_1' }));
    const rows = await runInScope(
      scope,
      async () =>
        (
          await db.execute<{ kind: string; payload: Record<string, unknown> }>(
            sql`select kind, payload from loyalty_event_work where subject_id = ${reviewId} order by kind`,
          )
        ).rows,
    );
    expect(rows).toEqual([
      {
        kind: 'review_published',
        payload: {
          customer_id: review.customer_id,
          rating: 4,
          body_length: 15,
          verified_purchase: true,
          has_media: true,
        },
      },
      { kind: 'review_removed', payload: {} },
    ]);
  });

  it('queues an email newsletter subscription once per customer (F20.4)', async () => {
    const customerId = newId();
    const event = (data: Record<string, unknown>) =>
      ({
        ...customerEvent('messaging.consent.changed', customerId, {}),
        data: {
          customer_id: encodePublicId('cus', customerId),
          channel: 'email',
          topic_id: null,
          topic_key: null,
          old_status: 'unsubscribed',
          new_status: 'subscribed',
          ...data,
        },
      }) as EventEnvelope;
    await handle(event({ channel: 'sms' }));
    await handle(event({ topic_key: 'promotions' }));
    await handle(event({ new_status: 'unsubscribed' }));
    expect(await count()).toBe(0);
    await handle(event({}));
    await handle(event({ topic_key: 'newsletter' }));
    expect(await count()).toBe(1);

    async function count() {
      return runInScope(scope, async () => {
        const result = await db.execute<{ n: number }>(
          sql`select count(*)::int as n from loyalty_event_work where subject_id = ${customerId}`,
        );
        return result.rows[0]?.n ?? 0;
      });
    }
  });
});

describe('loyalty guest claims and sign-ins (F20.3, F20.5)', () => {
  const work = (customerId: string) =>
    runInScope(
      scope,
      async () =>
        (
          await db.execute<{ kind: string }>(
            sql`select kind from loyalty_event_work where subject_id = ${customerId}`,
          )
        ).rows,
    );
  const lastActivity = (customerId: string) =>
    runInScope(
      scope,
      async () =>
        (
          await db.execute<{ last_activity_at: Date | string | null }>(
            sql`select last_activity_at from loyalty_member where customer_id = ${customerId}`,
          )
        ).rows[0]?.last_activity_at ?? null,
    );

  it('enrolls a claimed guest and queues its orders once when the program allows it', async () => {
    const guest = await customer(true);
    const claimed = {
      ...customerEvent('customer.account_claimed', guest, {}),
      data: { customer_id: encodePublicId('cus', guest), orders_linked: 2 },
    } as EventEnvelope;
    await runInScope(scope, () =>
      db.execute(sql`update loyalty_program set allow_guest_earning_claim = false`),
    );
    await handle(claimed);
    expect((await members()).some((row) => row.customer_id === guest)).toBe(true);
    expect(await work(guest)).toEqual([]);
    await runInScope(scope, () =>
      db.execute(sql`update loyalty_program set allow_guest_earning_claim = true`),
    );
    await handle(claimed);
    await handle(claimed);
    expect(await work(guest)).toEqual([{ kind: 'guest_claim' }]);
  });

  it('restarts the inactivity clock on sign-in only when the program counts it', async () => {
    const person = await customer(false);
    await handle(
      customerEvent('customer.created', person, { is_guest_profile: false, status: 'active' }),
    );
    const signedIn = (impersonation: boolean) =>
      handle({
        ...customerEvent('customer.signed_in', person, {}),
        data: { customer_id: encodePublicId('cus', person), method: 'password', impersonation },
      });
    await signedIn(false);
    expect(await lastActivity(person)).toBeNull();
    await runInScope(scope, () =>
      db.execute(sql`update loyalty_program set expiry_policy = 'inactivity', inactivity_months = 12,
        inactivity_activity_types = '{earn_purchase,login}'`),
    );
    await signedIn(true);
    expect(await lastActivity(person)).toBeNull();
    await signedIn(false);
    expect(new Date(String(await lastActivity(person))).toISOString()).toBe(
      '2026-12-20T10:00:00.000Z',
    );
  });
});

describe('loyalty reward codes (F20.8)', () => {
  it('marks a reward code used by an order and issued again when the order releases it', async () => {
    const codeId = newId();
    const orderId = newId();
    const redemptionId = newId();
    await runInScope(scope, async () => {
      const voucherId = newId();
      await db.insert(schema.voucher).values({
        id: voucherId,
        name: 'Loyalty reward',
        type: 'entire_order',
      } as never);
      await db.insert(schema.voucherCode).values({
        id: codeId,
        voucher_id: voucherId,
        code: 'LOYTEST1',
      } as never);
      const found = await db.execute<{ id: string; program_id: string; customer_id: string }>(
        sql`select id, program_id, customer_id from loyalty_member limit 1`,
      );
      const member = found.rows[0];
      if (!member) throw new Error('no member');
      await db.insert(schema.loyaltyRedemption).values({
        id: redemptionId,
        program_id: member.program_id,
        member_id: member.id,
        customer_id: member.customer_id,
        redemption_type: 'account_voucher',
        status: 'issued',
        points: 1000,
        voucher_code_id: codeId,
        issued_code: 'LOYTEST1',
        idempotency_key: `test:${redemptionId}`,
      });
    });
    const codeEvent = (type: string, data: Record<string, unknown>) =>
      ({
        ...customerEvent(type, codeId, {}),
        subject: { type: 'voucher', id: codeId },
        data: { voucher_code_id: encodePublicId('vcc', codeId), code: 'LOYTEST1', ...data },
      }) as EventEnvelope;
    const state = () =>
      runInScope(
        scope,
        async () =>
          (
            await db.execute<{ status: string; order_id: string | null }>(
              sql`select status, order_id from loyalty_redemption where id = ${redemptionId}`,
            )
          ).rows[0],
      );
    await handle(codeEvent('voucher.code_redeemed', { order_id: encodePublicId('ord', orderId) }));
    expect(await state()).toEqual({ status: 'used', order_id: orderId });
    await handle(
      codeEvent('voucher.code_released', {
        order_id: encodePublicId('ord', orderId),
        previous_status: 'redeemed',
        release_reason: 'order_cancelled',
      }),
    );
    expect(await state()).toEqual({ status: 'issued', order_id: null });
  });

  it('ends the referrals of an erased customer (F20.11 E21)', async () => {
    const referrer = await customer(false);
    const friend = await customer(false);
    const programId = newId();
    const codeId = newId();
    const rows = { live: newId(), rewarded: newId() };
    await runInScope(scope, async () => {
      await db.insert(schema.referralProgram).values({
        id: programId,
        status: 'active',
        referrer_reward: { type: 'points', points: 100 },
        referee_reward: { type: 'none' },
        fraud_settings: {
          block_disposable_email: true,
          normalize_email: true,
          checks: {},
          velocity: { max_referrals_per_referrer_per_day: 5 },
          weights: {},
          hold_threshold: 40,
          reject_threshold: 90,
          auto_reject: false,
        },
      });
      await db.insert(schema.referralCode).values({
        id: codeId,
        referral_program_id: programId,
        customer_id: friend,
        code: 'FRIEND12',
      });
      const base = {
        referral_program_id: programId,
        referral_code_id: codeId,
        referrer_customer_id: referrer,
        source: 'link' as const,
        expires_at: new Date(Date.now() + 86_400_000),
      };
      await db.insert(schema.referral).values([
        {
          ...base,
          id: rows.live,
          referee_customer_id: friend,
          referee_email: 'friend@example.com',
          referee_email_normalized: 'friend@example.com',
          status: 'awaiting_qualification',
        },
        { ...base, id: rows.rewarded, status: 'rewarded', referee_email: 'other@example.com' },
      ]);
    });
    await handle(customerEvent('customer.deleted', friend, { email: 'friend@example.com' }));
    const state = await runInScope(scope, async () => ({
      referrals: await db.select().from(schema.referral),
      codes: await db.select().from(schema.referralCode),
      events: (
        await db.execute<{ subject_id: string }>(
          sql`select subject_id from domain_event where type = 'referral.rejected'`,
        )
      ).rows,
    }));
    expect(state.referrals.find((row) => row.id === rows.live)).toMatchObject({
      status: 'rejected',
      rejected_reason: 'manual',
      review_note: 'customer_erased',
      referee_email: null,
      referee_email_normalized: null,
    });
    expect(state.referrals.find((row) => row.id === rows.rewarded)).toMatchObject({
      status: 'rewarded',
      referee_email: 'other@example.com',
    });
    expect(state.codes.map((row) => row.status)).toEqual(['disabled']);
    expect(state.events.map((row) => row.subject_id)).toEqual([rows.live]);
  });
});
