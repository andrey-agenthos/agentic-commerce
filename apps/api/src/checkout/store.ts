import {
  ApiError,
  assertExpectedVersion,
  checkoutError,
  decodePublicId,
  encodePublicId,
  type EventActorType,
} from '@commerce/contracts';
import { db, eq, schema, sql } from '@commerce/db';
import { emitEvent } from '@commerce/events';
import { environmentOf } from '../attributes/support.js';
import type { OperationContext } from '../gateway/handlers.js';
import { KeyChannelAccess } from '../products/ports.js';
import type { CheckoutSettings } from './settings.js';

// Loading a checkout for a request (BR-F15-12 access), the activity clock (§8.12 `touch` and
// `ttl`) and the actor of storefront writes.

export type CheckoutRow = schema.CheckoutRow;
export type LineRow = schema.CheckoutLineRow;

const keyChannels = new KeyChannelAccess();

export const notFound = (field = 'id') => new ApiError({ code: 'NOT_FOUND', field });

/** The shopper when a customer token came with the request, else the credential (01 §8). */
export function actorOf(context: OperationContext): { type: EventActorType; id: string | null } {
  if (context.customer) return { type: 'customer', id: context.customer.customerId };
  return {
    type: context.principal.actor.type as EventActorType,
    id: context.principal.actor.id,
  };
}

export const actorColumns = (context: OperationContext, prefix: 'created' | 'updated') => {
  const actor = actorOf(context);
  return prefix === 'created'
    ? { created_by_type: actor.type, created_by_id: actor.id }
    : { updated_by_type: actor.type, updated_by_id: actor.id };
};

export async function selectCheckout(id: string, lock: boolean): Promise<CheckoutRow | undefined> {
  const query = db
    .select()
    .from(schema.checkout)
    .where(sql`${schema.checkout.id} = ${id} and ${schema.checkout.deleted_at} is null`)
    .limit(1);
  const rows = await (lock ? query.for('update') : query);
  return rows[0];
}

/**
 * BR-F15-12: a Storefront request sees a checkout of its environment and of a channel its key may
 * use; a checkout attached to a customer only with that customer's token. Anything else is
 * NOT_FOUND, so existence never leaks.
 */
export async function loadStorefrontCheckout(
  context: OperationContext,
  ref: string,
  options: { lock?: boolean } = {},
): Promise<CheckoutRow> {
  environmentOf(context);
  const id = decodePublicId('chk', ref);
  if (id === undefined) throw notFound();
  const row = await selectCheckout(id, options.lock ?? false);
  if (!row) throw notFound();
  const restriction = await keyChannels.allowed(context);
  if (restriction && !restriction.has(row.channel_id)) throw notFound();
  if (row.customer_id !== null && context.customer?.customerId !== row.customer_id) {
    throw notFound();
  }
  return row;
}

/** An Admin read: any checkout of the environment the key's channels allow. */
export async function loadAdminCheckout(
  context: OperationContext,
  ref: string,
): Promise<CheckoutRow> {
  environmentOf(context);
  const id = decodePublicId('chk', ref);
  if (id === undefined) throw notFound();
  const row = await selectCheckout(id, false);
  if (!row) throw notFound();
  const restriction = await keyChannels.allowed(context);
  if (restriction && !restriction.has(row.channel_id)) throw notFound();
  return row;
}

/**
 * The checks of every storefront mutation: the checkout is active (CHECKOUT_NOT_ACTIVE), its
 * channel is active (BR-F15-01 CHANNEL_INACTIVE) and `expected_version` matches.
 */
export async function assertMutable(
  row: CheckoutRow,
  expectedVersion: number | undefined,
): Promise<void> {
  if (row.status !== 'active') throw checkoutError('CHECKOUT_NOT_ACTIVE', 'id');
  const [channel] = await db
    .select({ status: schema.channel.status })
    .from(schema.channel)
    .where(eq(schema.channel.id, row.channel_id))
    .limit(1);
  if (channel?.status !== 'active') throw new ApiError({ code: 'CHANNEL_INACTIVE' });
  assertExpectedVersion(row.version, expectedVersion);
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** §8.12 `ttl(c)`: how long an inactive checkout lives. */
export function expiresAt(
  facts: { lineCount: number; customerId: string | null; email: string | null },
  settings: CheckoutSettings,
  now: Date,
): Date {
  const ms =
    facts.lineCount === 0
      ? settings.expire_empty_after_hours * HOUR
      : facts.customerId !== null
        ? settings.expire_customer_after_days * DAY
        : facts.email !== null
          ? settings.expire_with_email_after_days * DAY
          : settings.expire_anonymous_after_days * DAY;
  return new Date(now.getTime() + ms);
}

/** Emits an event of a checkout with the request as its cause. */
export async function emitCheckoutEvent(
  context: OperationContext,
  type: string,
  checkout: { id: string; channel_id: string },
  data: unknown,
  changes?: Record<string, [unknown, unknown]>,
): Promise<void> {
  await emitEvent({
    type,
    subject: { id: checkout.id },
    channelId: checkout.channel_id,
    data,
    ...(changes && Object.keys(changes).length > 0 ? { changes } : {}),
    actor: actorOf(context),
    ...(context.via ? { actorVia: context.via } : {}),
    correlationId: context.requestId,
  });
}

/** BR-F15-09: storefront metadata has at most 20 keys, none starting with `_` or `app.`. */
export function assertStorefrontMetadata(metadata: Record<string, unknown>, field: string): void {
  const keys = Object.keys(metadata);
  if (keys.length > 20 || keys.some((key) => key.startsWith('_') || key.startsWith('app.'))) {
    throw checkoutError('METADATA_LIMIT', field, { max_keys: 20 });
  }
}

/**
 * §8.12 touch: activity on an abandoned checkout ends the episode (`checkout.reactivated`, F19
 * stops its recovery flow). Returns the columns to set with the activity.
 */
export async function reactivation(
  context: OperationContext,
  row: CheckoutRow,
  now: Date,
): Promise<{ abandoned_at?: null; reactivated_at?: Date }> {
  if (row.abandoned_at === null) return {};
  await emitCheckoutEvent(context, 'checkout.reactivated', row, {
    checkout_id: encodePublicId('chk', row.id),
    abandoned_at: row.abandoned_at.toISOString(),
    reactivated_at: now.toISOString(),
  });
  return { abandoned_at: null, reactivated_at: now };
}

/** Whether the request's key may use the channel (key channel restrictions, BR-F15-12). */
export async function keyAllowsChannel(
  context: OperationContext,
  channelId: string,
): Promise<boolean> {
  const restriction = await keyChannels.allowed(context);
  return restriction === null || restriction.has(channelId);
}
