import { decodePublicId, encodePublicId, type EventEnvelope } from '@commerce/contracts';
import { db, runInScope, sql } from '@commerce/db';
import { emitEvent, type ConsumerDefinition } from '@commerce/events';

/**
 * F20 §8.1 enrollment by customer events (slice F20.1, BR-F20-03 and BR-F20-06):
 * - `customer.created` / `customer.updated` of a registered, active customer enroll them when the
 *   program is active and enrolls automatically (a guest converted to an account counts too). A
 *   customer who opted out is not enrolled again.
 * - `customer.updated` with a new `birth_date` stamps `birth_date_changed_at` (F20.4 E11: birthday
 *   points wait until the date has been stable for the rule's `birth_date_stable_days`).
 * - `customer.account_claimed` enrolls the customer and queues the guest claim (F20.3, BR-F20-16).
 * - `customer.deleted` closes the member and their referrals and codes (F20.11 E21). Expiring the
 *   remaining points is the ledger's (F20.2).
 * - `customer.signed_in` restarts the inactivity clock when the program counts sign-ins (F20.5).
 * - F18 order events are queued for the API points job (F20.3, `queueOrderWork`).
 */

type CustomerData = { id?: string; is_guest_profile?: boolean; status?: string };

function memberEvent(
  type: string,
  envelope: EventEnvelope,
  row: { id: string; customer_id: string; status: string; enrollment_source: string },
  reason: string | null,
) {
  return emitEvent({
    type,
    subject: { id: row.id },
    data: {
      member_id: encodePublicId('lmb', row.id),
      customer_id: encodePublicId('cus', row.customer_id),
      status: row.status,
      enrollment_source: row.enrollment_source,
      reason,
    },
    actor: { type: 'system', id: null },
    ...(envelope.correlation_id ? { correlationId: envelope.correlation_id } : {}),
    causationId: envelope.id,
  });
}

export async function enrollFromCustomerEvent(envelope: EventEnvelope): Promise<boolean> {
  const data = (envelope.data ?? {}) as CustomerData;
  const customerId = decodePublicId('cus', String(data.id));
  if (
    customerId &&
    envelope.type === 'customer.updated' &&
    'birth_date' in (envelope.changes ?? {})
  ) {
    await db.execute(sql`
      update loyalty_member
         set birth_date_changed_at = ${envelope.occurred_at}::timestamptz,
             version = version + 1, updated_at = now(),
             updated_by_type = 'system', updated_by_id = null
       where customer_id = ${customerId}::uuid`);
  }
  if (!customerId || data.is_guest_profile !== false || data.status !== 'active') return false;
  return enrollCustomer(envelope, customerId);
}

/** Enrolls a registered customer in an active, automatic program (once). */
async function enrollCustomer(envelope: EventEnvelope, customerId: string): Promise<boolean> {
  const inserted = await db.execute<{
    id: string;
    customer_id: string;
    status: string;
    enrollment_source: string;
  }>(sql`
    insert into loyalty_member (id, program_id, customer_id, enrollment_source, created_by_type)
    select gen_random_uuid(), p.id, ${customerId}::uuid, 'auto_signup', 'system'
      from loyalty_program p
     where p.status = 'active' and p.enrollment_mode = 'automatic'
    on conflict (environment_id, program_id, customer_id) do nothing
    returning id, customer_id, status, enrollment_source`);
  const row = inserted.rows[0];
  if (!row) return false;
  await memberEvent('loyalty.member.enrolled', envelope, row, null);
  return true;
}

/**
 * F20.3 guest claim (BR-F20-16, AC-F20-32): `customer.account_claimed` (a guest profile proved
 * its email and became an account, its guest orders stay on it) enrolls the customer and queues a
 * `guest_claim` for the points job, which earns those orders, when the program allows it.
 */
export async function claimGuestOrders(envelope: EventEnvelope): Promise<boolean> {
  const data = (envelope.data ?? {}) as { customer_id?: string };
  const customerId = data.customer_id ? decodePublicId('cus', data.customer_id) : undefined;
  if (!customerId) return false;
  await enrollCustomer(envelope, customerId);
  const inserted = await db.execute(sql`
    insert into loyalty_event_work (id, kind, subject_id, payload, occurred_at)
    select gen_random_uuid(), 'guest_claim', ${customerId}::uuid, '{}'::jsonb,
           ${envelope.occurred_at}::timestamptz
     where exists (select 1 from loyalty_program p
                    where p.status = 'active' and p.allow_guest_earning_claim)
    on conflict (environment_id, kind, subject_id) do nothing`);
  return (inserted.rowCount ?? 0) > 0;
}

export async function closeFromCustomerDeleted(envelope: EventEnvelope): Promise<boolean> {
  const data = (envelope.data ?? {}) as CustomerData;
  const customerId = decodePublicId('cus', String(data.id));
  if (!customerId) return false;
  const closed = await db.execute<{
    id: string;
    customer_id: string;
    status: string;
    enrollment_source: string;
  }>(sql`
    update loyalty_member
       set status = 'closed', closed_at = now(), balance_available = 0, balance_pending = 0,
           balance_held = 0, version = version + 1, updated_at = now(),
           updated_by_type = 'system', updated_by_id = null
     where customer_id = ${customerId}::uuid and status <> 'closed'
    returning id, customer_id, status, enrollment_source`);
  for (const row of closed.rows) {
    await memberEvent('loyalty.member.closed', envelope, row, 'account_closed');
  }
  const referrals = await closeReferrals(envelope, customerId);
  return closed.rows.length > 0 || referrals;
}

/** F20.11 E21: live referrals of an erased customer end, their codes stop, their e-mail goes. */
async function closeReferrals(envelope: EventEnvelope, customerId: string): Promise<boolean> {
  const rejected = await db.execute<{
    id: string;
    referrer_customer_id: string;
    referee_customer_id: string | null;
    fraud_score: number;
    fraud_signals: unknown;
  }>(sql`
    update referral
       set status = 'rejected', rejected_reason = 'manual', rejected_at = now(),
           review_note = 'customer_erased', version = version + 1, updated_at = now(),
           updated_by_type = 'system', updated_by_id = null
     where (referrer_customer_id = ${customerId}::uuid or referee_customer_id = ${customerId}::uuid)
       and status in ('pending', 'awaiting_qualification', 'qualified', 'on_hold')
    returning id, referrer_customer_id, referee_customer_id, fraud_score, fraud_signals`);
  for (const row of rejected.rows) {
    await emitEvent({
      type: 'referral.rejected',
      subject: { id: row.id },
      data: {
        referral_id: encodePublicId('rfl', row.id),
        referrer_customer_id: encodePublicId('cus', row.referrer_customer_id),
        referee_customer_id: row.referee_customer_id
          ? encodePublicId('cus', row.referee_customer_id)
          : null,
        reason: 'manual',
        fraud_score: row.fraud_score,
        fraud_signals: row.fraud_signals,
      },
      actor: { type: 'system', id: null },
      ...(envelope.correlation_id ? { correlationId: envelope.correlation_id } : {}),
      causationId: envelope.id,
    });
  }
  await db.execute(sql`
    update referral set referee_email = null, referee_email_normalized = null
     where referee_customer_id = ${customerId}::uuid and referee_email is not null`);
  const codes = await db.execute(sql`
    update referral_code set status = 'disabled', updated_at = now()
     where customer_id = ${customerId}::uuid and status = 'active'`);
  return rejected.rows.length > 0 || (codes.rowCount ?? 0) > 0;
}

const ORDER_WORK: Record<string, string> = {
  'order.paid': 'paid',
  'order.fulfilled': 'fulfilled',
  'order.fulfillment.delivered': 'delivered',
  'order.cancelled': 'cancelled',
  'order.refunded': 'refunded',
  'order.updated': 'edited',
};

type OrderEventData = {
  id?: string;
  order?: { id?: string };
  refund?: { id?: string };
  fulfillment?: { id?: string };
};

/**
 * F20.3: an order event becomes a row of `loyalty_order_work` for the API points job, which reads
 * the order and earns or reverses purchase points. Only queued while a program runs.
 */
export async function queueOrderWork(envelope: EventEnvelope): Promise<boolean> {
  const kind = ORDER_WORK[envelope.type];
  if (!kind) return false;
  // E9: only an edit or cancellation of units changes what the order earned.
  if (kind === 'edited' && !envelope.changes?.['lines']) return false;
  const data = (envelope.data ?? {}) as OrderEventData;
  const orderId = decodePublicId('ord', String(data.order?.id ?? data.id));
  if (!orderId) return false;
  const ref =
    kind === 'refunded'
      ? (data.refund?.id ?? envelope.id)
      : kind === 'delivered'
        ? (data.fulfillment?.id ?? envelope.id)
        : kind === 'edited'
          ? envelope.id
          : kind;
  const inserted = await db.execute(sql`
    insert into loyalty_order_work (id, order_id, kind, ref, occurred_at)
    select gen_random_uuid(), ${orderId}::uuid, ${kind}, ${ref}, ${envelope.occurred_at}::timestamptz
     where exists (select 1 from loyalty_program p where p.status in ('active', 'paused'))
    on conflict (environment_id, order_id, kind, ref) do nothing`);
  return (inserted.rowCount ?? 0) > 0;
}

const REVIEW_WORK: Record<string, 'review_published' | 'review_removed'> = {
  'review.published': 'review_published',
  'review.rejected': 'review_removed',
  'review.deleted': 'review_removed',
};

type ReviewEventData = {
  id?: string;
  customer_id?: string | null;
  rating?: number;
  body?: string | null;
  is_verified_purchase?: boolean;
  media?: unknown[];
  incentive_eligible?: boolean;
};

/**
 * F20.4 (BR-F20-20): a published review a customer may earn for, or a removed one whose award is
 * reversed, becomes a row of `loyalty_event_work` with what the rules check. Only queued while a
 * program runs.
 */
export async function queueReviewWork(envelope: EventEnvelope): Promise<boolean> {
  const kind = REVIEW_WORK[envelope.type];
  if (!kind) return false;
  const data = (envelope.data ?? {}) as ReviewEventData;
  const reviewId = data.id ? decodePublicId('rev', data.id) : undefined;
  if (!reviewId) return false;
  if (kind === 'review_published' && (data.incentive_eligible !== true || !data.customer_id)) {
    return false;
  }
  const payload =
    kind === 'review_published'
      ? {
          customer_id: data.customer_id,
          rating: data.rating ?? 0,
          body_length: (data.body ?? '').length,
          verified_purchase: data.is_verified_purchase ?? false,
          has_media: (data.media?.length ?? 0) > 0,
        }
      : {};
  const inserted = await db.execute(sql`
    insert into loyalty_event_work (id, kind, subject_id, payload, occurred_at)
    select gen_random_uuid(), ${kind}, ${reviewId}::uuid, ${JSON.stringify(payload)}::jsonb,
           ${envelope.occurred_at}::timestamptz
     where exists (select 1 from loyalty_program p where p.status in ('active', 'paused'))
    on conflict (environment_id, kind, subject_id) do nothing`);
  return (inserted.rowCount ?? 0) > 0;
}

/** Topics that count as the newsletter (F20 §10: default `newsletter`; channel-level consent too). */
const NEWSLETTER_TOPICS = new Set(['newsletter']);

/**
 * F20.4 (BR-F20-15): an email marketing subscription queues the newsletter opt-in award once per
 * customer (`messaging.consent.changed`, channel `email`, `new_status = subscribed`).
 */
export async function queueNewsletterWork(envelope: EventEnvelope): Promise<boolean> {
  const data = (envelope.data ?? {}) as {
    customer_id?: string;
    channel?: string;
    topic_key?: string | null;
    new_status?: string;
  };
  if (data.channel !== 'email' || data.new_status !== 'subscribed') return false;
  if (data.topic_key && !NEWSLETTER_TOPICS.has(data.topic_key)) return false;
  const customerId = data.customer_id ? decodePublicId('cus', data.customer_id) : undefined;
  if (!customerId) return false;
  const inserted = await db.execute(sql`
    insert into loyalty_event_work (id, kind, subject_id, payload, occurred_at)
    select gen_random_uuid(), 'newsletter_opt_in', ${customerId}::uuid, '{}'::jsonb,
           ${envelope.occurred_at}::timestamptz
     where exists (select 1 from loyalty_program p where p.status = 'active')
    on conflict (environment_id, kind, subject_id) do nothing`);
  return (inserted.rowCount ?? 0) > 0;
}

type CodeEventData = {
  voucher_code_id?: string;
  order_id?: string | null;
  previous_status?: string;
};

/**
 * F20.8 §5.10: a loyalty reward code used by an order marks its redemption `used` (with the
 * order); a released redemption of that code (order cancelled) makes it `issued` again.
 */
export async function trackRewardCode(envelope: EventEnvelope): Promise<boolean> {
  const data = (envelope.data ?? {}) as CodeEventData;
  const codeId = data.voucher_code_id ? decodePublicId('vcc', data.voucher_code_id) : undefined;
  if (!codeId) return false;
  if (envelope.type === 'voucher.code_redeemed') {
    const orderId = data.order_id ? (decodePublicId('ord', data.order_id) ?? null) : null;
    const used = await db.execute(sql`
      update loyalty_redemption
         set status = 'used', order_id = ${orderId}::uuid, version = version + 1,
             updated_at = now(), updated_by_type = 'system', updated_by_id = null
       where voucher_code_id = ${codeId}::uuid and status = 'issued'`);
    return (used.rowCount ?? 0) > 0;
  }
  if (data.previous_status !== 'redeemed') return false;
  const reissued = await db.execute(sql`
    update loyalty_redemption
       set status = 'issued', order_id = null, version = version + 1,
           updated_at = now(), updated_by_type = 'system', updated_by_id = null
     where voucher_code_id = ${codeId}::uuid and status = 'used'
       and (issued_expires_at is null or issued_expires_at > now())`);
  return (reissued.rowCount ?? 0) > 0;
}

/**
 * §5.1 `inactivity_activity_types` `login`: a sign-in restarts the member's inactivity clock when
 * the program counts it (staff signing in as the customer does not).
 */
export async function recordSignIn(envelope: EventEnvelope): Promise<boolean> {
  const data = (envelope.data ?? {}) as { customer_id?: string; impersonation?: boolean };
  const customerId = data.customer_id ? decodePublicId('cus', data.customer_id) : undefined;
  if (!customerId || data.impersonation === true) return false;
  const updated = await db.execute(sql`
    update loyalty_member m
       set last_activity_at = greatest(m.last_activity_at, ${envelope.occurred_at}::timestamptz)
      from loyalty_program p
     where p.id = m.program_id and m.customer_id = ${customerId}::uuid and m.status = 'active'
       and p.expiry_policy = 'inactivity' and 'login' = any(p.inactivity_activity_types)`);
  return (updated.rowCount ?? 0) > 0;
}

const CODE_EVENTS = new Set(['voucher.code_redeemed', 'voucher.code_released']);

export const loyaltyEnrollmentConsumer: ConsumerDefinition = {
  key: 'loyalty',
  types: [
    'customer.created',
    'customer.updated',
    'customer.deleted',
    'customer.account_claimed',
    'customer.signed_in',
    ...Object.keys(ORDER_WORK),
    ...Object.keys(REVIEW_WORK),
    'messaging.consent.changed',
    ...CODE_EVENTS,
  ],
  async handle(envelope, { scope }) {
    if (scope.kind !== 'environment') return;
    await runInScope(scope, () =>
      CODE_EVENTS.has(envelope.type)
        ? trackRewardCode(envelope)
        : envelope.type in ORDER_WORK
          ? queueOrderWork(envelope)
          : envelope.type in REVIEW_WORK
            ? queueReviewWork(envelope)
            : envelope.type === 'messaging.consent.changed'
              ? queueNewsletterWork(envelope)
              : envelope.type === 'customer.deleted'
                ? closeFromCustomerDeleted(envelope)
                : envelope.type === 'customer.account_claimed'
                  ? claimGuestOrders(envelope)
                  : envelope.type === 'customer.signed_in'
                    ? recordSignIn(envelope)
                    : enrollFromCustomerEvent(envelope),
    );
  },
};
