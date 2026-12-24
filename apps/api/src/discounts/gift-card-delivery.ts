import { randomUUID } from 'node:crypto';
import { encodePublicId } from '@commerce/contracts';
import { db, eq, runCrossEnv, runInScope, schema, sql } from '@commerce/db';
import { emit, type EventContext } from '../attributes/support.js';
import type { GiftCardKeys } from './gift-card-codes.js';
import { emitBalanceChanged, gcId, lockCard, postLedger, type CardRow } from './gift-cards.js';
import { units } from './money.js';
import type { GiftCardMailer, GiftCardMailOutcome } from './ports.js';
import { loadSettings } from './settings.js';

// F13.13 delivery and expiry of gift cards (§7.4, §7.5, §8.12.1, §10.1):
// - delivery: the code is emailed in-process through F19 (`GiftCardMailer`, notification
//   `gift_card.delivery`; the code never travels in an event) when a card is created to be sent
//   now, when its `send_at` is reached, or on resend. The queued message id is kept on the card;
//   F19's `message.*` events set `delivery_status` (worker consumer `gift_card_delivery`).
// - expiry: cards past `expires_at` become `expired` and forfeit their balance (`expired` entry,
//   `gift_card.expired`); active cards with a balance get `gift_card.expiring` once per reminder
//   day of `gift_card_expiry_reminder_days` (the smallest day reached, again for a new expiry).
// The jobs are idempotent: a card is locked and checked again before anything is written.

/** The worker schedules these jobs (apps/worker/src/jobs); the API runs them. */
export const GIFT_CARDS_DELIVERY_JOB = 'gift_cards.delivery';
export const GIFT_CARDS_EXPIRY_JOB = 'gift_cards.expiry';

const BATCH = 200;
const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;
/** F19 not configured: the job looks at the card again after this long. */
const NOT_CONFIGURED_RETRY_MS = 60 * MINUTE_MS;
/** Transient errors: backoff 2, 4, 8 … minutes (at most an hour); the card fails after this many. */
export const MAX_DELIVERY_ATTEMPTS = 5;

type Environment = { id: string; organization_id: string };

export type DeliveryDependencies = { keys: GiftCardKeys; mailer: GiftCardMailer };

const systemContext = (): EventContext => ({
  requestId: `req_${randomUUID()}`,
  principal: { actor: { type: 'system', id: null } },
});

const iso = (value: Date | null) => (value === null ? null : value.toISOString());
const isoDate = (value: Date | null) => (value === null ? null : value.toISOString().slice(0, 10));

/** Where the code of a card goes: the recipient, else whom it was issued to. */
export const deliveryEmail = (card: CardRow): string | null =>
  card.recipient_email ?? card.issued_to_email;

async function channelLocale(channelId: string | null): Promise<string | null> {
  if (channelId === null) return null;
  const rows = await db.execute<{ locale: string }>(
    sql`select default_locale as locale from channel where id = ${channelId}::uuid`,
  );
  return rows.rows[0]?.locale ?? null;
}

async function updateCard(card: CardRow, changes: Partial<typeof schema.giftCard.$inferInsert>) {
  const [row] = await db
    .update(schema.giftCard)
    .set({ ...changes, version: sql`${schema.giftCard.version} + 1` })
    .where(eq(schema.giftCard.id, card.id))
    .returning();
  return row ?? card;
}

/**
 * Emails the code of a card the caller has locked (§7.5). The send is idempotent per card and
 * send number (`send_count + 1`): a retry of the same send queues no second message.
 * - `queued`: a `sent_to_customer` (first) or `resent` entry, `delivery_status: pending` until F19
 *   reports, `send_count + 1`, `last_sent_at`, `delivery_message_id`;
 * - `not_configured`: stays `pending` without a message; the job tries again in an hour;
 * - `retry`: the same, with backoff; after `MAX_DELIVERY_ATTEMPTS` it is `failed`;
 * - `failed`: `delivery_status: failed` and a `delivery_failed` entry.
 * `email` replaces the recipient whatever the outcome.
 */
export async function requestDelivery(
  deps: DeliveryDependencies,
  card: CardRow,
  context: EventContext,
  options: { kind: 'send' | 'resend'; at: Date; email?: string | null; channelId?: string | null },
): Promise<{ card: CardRow; outcome: GiftCardMailOutcome['status'] }> {
  const email = options.email ?? deliveryEmail(card);
  if (email === null) return { card, outcome: 'failed' };
  const channelId =
    options.channelId ?? card.bought_in_channel_id ?? card.usable_channel_ids[0] ?? null;
  const recipient = options.email ? { recipient_email: options.email } : {};
  const outcome = await deps.mailer.send(card.environment_id, context, {
    giftCardId: card.id,
    attempt: card.send_count + 1,
    email,
    customerId: options.email ? null : card.issued_to_customer_id,
    channelId,
    locale: await channelLocale(channelId),
    giftCard: {
      code: deps.keys.open(card.environment_id, card.code_ciphertext),
      last4: card.code_last4,
      balance: card.current_balance_amount,
      initial_balance: card.initial_balance_amount,
      currency: card.currency,
      expires_on: isoDate(card.expires_at),
      recipient_name: card.recipient_name,
      sender_name: card.sender_name,
      message: card.personal_message,
      // The storefront route of F13.14; templates fall back to `store.url`.
      redeem_url: null,
    },
  });
  switch (outcome.status) {
    case 'queued': {
      const posted = await postLedger(
        card,
        {
          type: options.kind === 'send' && card.send_count === 0 ? 'sent_to_customer' : 'resent',
          data: { email, message_id: outcome.messageId },
        },
        context,
        {
          delivery_status: 'pending',
          send_count: card.send_count + 1,
          last_sent_at: options.at,
          delivery_message_id: outcome.messageId,
          delivery_attempts: 0,
          delivery_retry_at: null,
          ...recipient,
        },
      );
      return { card: posted.card, outcome: 'queued' };
    }
    case 'not_configured':
      return {
        card: await updateCard(card, {
          delivery_status: 'pending',
          delivery_message_id: null,
          delivery_retry_at: new Date(options.at.getTime() + NOT_CONFIGURED_RETRY_MS),
          ...recipient,
        }),
        outcome: 'not_configured',
      };
    case 'retry': {
      const attempts = card.delivery_attempts + 1;
      if (attempts < MAX_DELIVERY_ATTEMPTS) {
        const backoff = Math.min(2 ** attempts * MINUTE_MS, 60 * MINUTE_MS);
        return {
          card: await updateCard(card, {
            delivery_status: 'pending',
            delivery_message_id: null,
            delivery_attempts: attempts,
            delivery_retry_at: new Date(options.at.getTime() + backoff),
            ...recipient,
          }),
          outcome: 'retry',
        };
      }
      return {
        card: await deliveryFailed(card, context, email, outcome.error, recipient),
        outcome: 'failed',
      };
    }
    case 'failed':
      return {
        card: await deliveryFailed(card, context, email, outcome.error, recipient),
        outcome: 'failed',
      };
  }
}

async function deliveryFailed(
  card: CardRow,
  context: EventContext,
  email: string,
  error: string,
  recipient: { recipient_email?: string },
): Promise<CardRow> {
  const posted = await postLedger(
    card,
    { type: 'delivery_failed', reason: error, data: { email } },
    context,
    {
      delivery_status: 'failed',
      delivery_message_id: null,
      delivery_attempts: 0,
      delivery_retry_at: null,
      ...recipient,
    },
  );
  return posted.card;
}

/**
 * §7.5: an active card is due when its send time came, or it waits for a send that has no
 * message yet (never sent, F19 not configured, a transient error) and its retry time came.
 */
const DUE_DELIVERY = (at: Date) => sql`status = 'active'
  and ((delivery_status = 'scheduled' and send_at <= ${at})
    or (delivery_status = 'pending' and delivery_message_id is null
        and (delivery_retry_at is null or delivery_retry_at <= ${at})))`;

async function environmentsWhere(
  reason: 'gift_card_delivery_scan' | 'gift_card_expiry_scan',
  where: ReturnType<typeof sql>,
) {
  return runCrossEnv(reason, async () => {
    const rows = await db.execute<Environment>(sql`
      select e.id, e.organization_id from environment e
       where exists (select 1 from gift_card c where c.environment_id = e.id and ${where})`);
    return rows.rows;
  });
}

const inEnvironment = <T>(environment: Environment, run: () => Promise<T>) =>
  runInScope(
    {
      kind: 'environment',
      organizationId: environment.organization_id,
      environmentId: environment.id,
    },
    run,
  );

/** The `gift_cards.delivery` job: due deliveries of every environment, each card locked. */
export function giftCardDeliveryJob(deps: DeliveryDependencies) {
  return {
    async tick(at = new Date()): Promise<number> {
      let sent = 0;
      for (const environment of await environmentsWhere(
        'gift_card_delivery_scan',
        DUE_DELIVERY(at),
      )) {
        sent += await inEnvironment(environment, async () => {
          const due = await db.execute<{ id: string }>(sql`
            select id from gift_card where ${DUE_DELIVERY(at)}
             order by coalesce(send_at, created_at), id limit ${BATCH}`);
          let count = 0;
          for (const { id } of due.rows) {
            count += await db.transaction(async () => {
              const card = await lockCard(id);
              if (!card || card.status !== 'active') return 0;
              const scheduled =
                card.delivery_status === 'scheduled' && card.send_at !== null && card.send_at <= at;
              const waiting =
                card.delivery_status === 'pending' &&
                card.delivery_message_id === null &&
                (card.delivery_retry_at === null || card.delivery_retry_at <= at);
              if (!scheduled && !waiting) return 0;
              if (deliveryEmail(card) === null) {
                await db
                  .update(schema.giftCard)
                  .set({ delivery_status: 'not_required' })
                  .where(eq(schema.giftCard.id, card.id));
                return 0;
              }
              const sent = await requestDelivery(deps, card, systemContext(), {
                kind: card.send_count === 0 ? 'send' : 'resend',
                at,
              });
              return sent.outcome === 'queued' ? 1 : 0;
            });
          }
          return count;
        });
      }
      return sent;
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Expiry (§7.4, §8.12.1) and reminders (§10.1 `gift_card.expiring`)

const DUE_EXPIRY = (at: Date) =>
  sql`status in ('active', 'deactivated') and expires_at is not null and expires_at <= ${at}`;

/** Active cards with a balance that expire within `maxDays`, the candidates of a reminder. */
const REMINDER_WINDOW = (at: Date, maxDays: number) => sql`status = 'active'
  and current_balance_amount > 0 and expires_at > ${at}
  and expires_at <= ${new Date(at.getTime() + maxDays * DAY_MS)}`;

/** Expires one locked card: the balance is forfeited by an `expired` entry. */
async function expireCard(card: CardRow, at: Date): Promise<boolean> {
  if (card.status !== 'active' && card.status !== 'deactivated') return false;
  if (card.expires_at === null || card.expires_at > at) return false;
  const context = systemContext();
  const balance = units(card.current_balance_amount) ?? 0n;
  const posted = await postLedger(
    card,
    {
      type: 'expired',
      ...(balance > 0n ? { delta: -balance } : {}),
      data: { expires_at: iso(card.expires_at) },
    },
    context,
    { status: 'expired' },
  );
  await emit(context, 'gift_card.expired', card.id, {
    gift_card_id: gcId(card.id),
    forfeited_balance: card.current_balance_amount,
    currency: card.currency,
    expires_at: card.expires_at.toISOString(),
  });
  await emitBalanceChanged(context, posted.card, posted.event);
  return true;
}

type Reminded = {
  id: string;
  expires_at: Date;
  current_balance_amount: string;
  currency: string;
  code_last4: string;
  issued_to_customer_id: string | null;
  issued_to_email: string | null;
  recipient_email: string | null;
  reminder: number;
};

/**
 * Marks and announces the reminders that are due in the environment in scope: per card the
 * smallest reminder day its expiry falls within, unless that day (or a smaller one) was already
 * sent for the same expiry.
 */
async function remind(days: readonly number[], at: Date): Promise<number> {
  const valid = [...new Set(days.filter((day) => Number.isInteger(day) && day > 0))];
  if (valid.length === 0) return 0;
  const list = sql.join(
    valid.map((day) => sql`${day}`),
    sql`, `,
  );
  const rows = await db.execute<Reminded>(sql`
    with due as (
      select c.id,
        (select min(d) from unnest(array[${list}]::int[]) d
          where c.expires_at <= ${at}::timestamptz + make_interval(days => d)) as reminder
      from gift_card c
      where ${REMINDER_WINDOW(at, Math.max(...valid))}
    )
    update gift_card g set expiry_reminder_days = due.reminder, expiry_reminder_for = g.expires_at
      from due
     where g.id = due.id
       and (g.expiry_reminder_for is distinct from g.expires_at
         or g.expiry_reminder_days is null or due.reminder < g.expiry_reminder_days)
    returning g.id, g.expires_at, g.current_balance_amount, g.currency::text as currency,
      g.code_last4, g.issued_to_customer_id, g.issued_to_email::text as issued_to_email,
      g.recipient_email::text as recipient_email, due.reminder`);
  const context = systemContext();
  for (const row of rows.rows) {
    const expiresAt = new Date(row.expires_at);
    await emit(context, 'gift_card.expiring', row.id, {
      gift_card_id: gcId(row.id),
      expires_at: expiresAt.toISOString(),
      balance: row.current_balance_amount,
      currency: row.currency,
      days_left: Math.max(1, Math.ceil((expiresAt.getTime() - at.getTime()) / DAY_MS)),
      reminder_days: row.reminder,
      code_last4: row.code_last4,
      issued_to_customer_id: row.issued_to_customer_id
        ? encodePublicId('cus', row.issued_to_customer_id)
        : null,
      issued_to_email: row.issued_to_email,
      recipient_email: row.recipient_email,
    });
  }
  return rows.rows.length;
}

/** The `gift_cards.expiry` job: expires due cards, then sends the due reminders. */
export function giftCardExpiryJob() {
  return {
    async tick(at = new Date()): Promise<{ expired: number; reminded: number }> {
      let expired = 0;
      let reminded = 0;
      // Reminder windows are store settings (≤ 10 years of days); any active card with a balance
      // and an expiry is a candidate for the scan, the environment filters with its own days.
      const environments = await environmentsWhere(
        'gift_card_expiry_scan',
        sql`(${DUE_EXPIRY(at)}) or (status = 'active' and current_balance_amount > 0 and expires_at > ${at})`,
      );
      for (const environment of environments) {
        await inEnvironment(environment, async () => {
          const due = await db.execute<{ id: string }>(sql`
            select id from gift_card where ${DUE_EXPIRY(at)} order by expires_at, id limit ${BATCH}`);
          for (const { id } of due.rows) {
            const done = await db.transaction(async () => {
              const card = await lockCard(id);
              return card ? expireCard(card, at) : false;
            });
            if (done) expired += 1;
          }
          const settings = await loadSettings(environment.id);
          reminded += await remind(settings.gift_card_expiry_reminder_days, at);
        });
      }
      return { expired, reminded };
    },
  };
}
