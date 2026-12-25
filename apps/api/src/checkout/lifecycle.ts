import { encodePublicId } from '@commerce/contracts';
import { and, db, eq, inArray, runCrossEnv, runInScope, schema, sql } from '@commerce/db';
import type { OperationContext } from '../gateway/handlers.js';
import { jobContext } from './auto-complete.js';
import type { CheckoutDependencies } from './ports.js';
import { loadCheckoutSettings, type CheckoutSettings } from './settings.js';
import { currencyDecimals } from './pricing/pipeline.js';
import { unitsOf } from './pricing/steps.js';
import { recoveryLink } from './recovery.js';
import { emitCheckoutEvent, type CheckoutRow } from './store.js';
import { formatDecimal } from '../taxes/engine/money.js';

// F15 §8.12 expiry and purge (slice F15.10). The worker schedules `checkout.expire` (every 10
// minutes) and `checkout.purge` (daily); the API processes both in `CheckoutModule`.
//
// Expiry: an active checkout past `expires_at` gives its F10 reservations and F13 discount
// reservations back, becomes `expired` and emits `checkout.expired {reason: inactivity}`. F16's
// `release_checkout_funds` is not built: a payment on an expired checkout stays with F16 (the
// purge keeps such checkouts). F20 loyalty holds arrive with F20.
//
// Purge: expired checkouts older than `purge_expired_after_days` without authorized or charged
// payments, and completed checkouts older than `purge_completed_after_days` for which F10 holds no
// stock, are deleted with their lines (cascade). Orders and transactions keep their own copies.

export const EXPIRE_JOB = 'checkout.expire';
export const PURGE_JOB = 'checkout.purge';
export const ABANDON_JOB = 'checkout.abandon';
const HOUR_MS = 60 * 60 * 1000;
const BATCH = 500;
const DAY_MS = 24 * 60 * 60 * 1000;

type Environment = { id: string; organization_id: string; store_id: string; type: string };

async function environmentsWith(
  reason: 'checkout_expiry' | 'checkout_purge' | 'checkout_abandonment',
  where: ReturnType<typeof sql>,
) {
  return runCrossEnv(reason, async () => {
    const found = await db.execute<Environment>(sql`
      select e.id, e.organization_id, e.store_id, e.type from environment e
      where exists (select 1 from checkout c where c.environment_id = e.id and ${where})
      limit 500`);
    return found.rows;
  });
}

function inScope<T>(environment: Environment, fn: (context: OperationContext) => Promise<T>) {
  return runInScope(
    {
      kind: 'environment',
      organizationId: environment.organization_id,
      environmentId: environment.id,
    },
    () => fn(jobContext(environment)),
  );
}

/**
 * Expires one locked, active checkout: F10 reservations and F13 discount reservations go back, the
 * status becomes `expired` and `checkout.expired` is emitted (the job and `checkout.expire`).
 */
export async function expireRow(
  deps: Pick<CheckoutDependencies, 'stock' | 'discounts' | 'payments' | 'loyalty'>,
  context: OperationContext,
  row: CheckoutRow,
  reason: 'inactivity' | 'admin',
): Promise<CheckoutRow> {
  await deps.stock.release(row.id);
  await deps.discounts.releaseExpired?.(row.id);
  const [updated] = await db
    .update(schema.checkout)
    .set({
      status: 'expired',
      auto_complete_at: null,
      version: sql`${schema.checkout.version} + 1`,
    })
    .where(eq(schema.checkout.id, row.id))
    .returning();
  const current = updated ?? row;
  await emitCheckoutEvent(context, 'checkout.expired', current, {
    checkout_id: encodePublicId('chk', current.id),
    channel_id: encodePublicId('chn', current.channel_id),
    reason,
    merged_into: null,
  });
  // F16 §8.9: funds of an expired checkout are released now when its TTL already passed.
  await deps.payments.releaseFunds?.(context, current.id);
  // F20 BR-F20-33: points held for the checkout come back.
  await deps.loyalty.release(context, current.id, true);
  return current;
}

export function checkoutLifecycle(deps: CheckoutDependencies) {
  /** Expires the due checkouts of the environment in scope. */
  async function expireEnvironment(context: OperationContext, at: Date): Promise<number> {
    const due = await db
      .select({ id: schema.checkout.id })
      .from(schema.checkout)
      .where(
        and(
          eq(schema.checkout.status, 'active'),
          sql`${schema.checkout.expires_at} < ${at.toISOString()}::timestamptz`,
        ),
      )
      .orderBy(schema.checkout.expires_at)
      .limit(BATCH);
    let expired = 0;
    for (const { id } of due) {
      const done = await db.transaction(async () => {
        const [row] = await db
          .select()
          .from(schema.checkout)
          .where(eq(schema.checkout.id, id))
          .for('update', { skipLocked: true });
        if (!row || row.status !== 'active' || row.expires_at.getTime() >= at.getTime()) {
          return false;
        }
        await expireRow(deps, context, row, 'inactivity');
        return true;
      });
      if (done) expired += 1;
    }
    return expired;
  }

  /** Deletes the purgeable checkouts of the environment in scope. */
  async function purgeEnvironment(at: Date): Promise<number> {
    const channels = await db
      .selectDistinct({ id: schema.checkout.channel_id })
      .from(schema.checkout)
      .where(inArray(schema.checkout.status, ['expired', 'completed']));
    let purged = 0;
    for (const channel of channels) {
      const settings: CheckoutSettings = await loadCheckoutSettings(channel.id);
      const expiredBefore = new Date(at.getTime() - settings.purge_expired_after_days * DAY_MS);
      const completedBefore = new Date(at.getTime() - settings.purge_completed_after_days * DAY_MS);
      const candidates = await db
        .select({ id: schema.checkout.id, status: schema.checkout.status })
        .from(schema.checkout)
        .where(
          and(
            eq(schema.checkout.channel_id, channel.id),
            sql`((${schema.checkout.status} = 'expired'
                   and ${schema.checkout.updated_at} < ${expiredBefore.toISOString()}::timestamptz)
                 or (${schema.checkout.status} = 'completed'
                   and ${schema.checkout.completed_at} < ${completedBefore.toISOString()}::timestamptz))`,
          ),
        )
        .limit(BATCH);
      const ids: string[] = [];
      for (const candidate of candidates) {
        if (candidate.status === 'expired') {
          const paid = await deps.payments.summary(candidate.id);
          if (paid.authorized > 0n || paid.charged > 0n) continue;
        } else if (await deps.stock.holdsStock?.(candidate.id)) {
          continue;
        }
        ids.push(candidate.id);
      }
      if (ids.length === 0) continue;
      const deleted = await db
        .delete(schema.checkout)
        .where(inArray(schema.checkout.id, ids))
        .returning({ id: schema.checkout.id });
      purged += deleted.length;
    }
    return purged;
  }

  /** One run of `checkout.expire`: every environment with checkouts past their expiry. */
  async function expireTick(at: Date = deps.now()): Promise<number> {
    const environments = await environmentsWith(
      'checkout_expiry',
      sql`c.status = 'active' and c.expires_at < ${at.toISOString()}::timestamptz`,
    );
    let total = 0;
    for (const environment of environments) {
      total += await inScope(environment, (context) => expireEnvironment(context, at));
    }
    return total;
  }

  /** One run of `checkout.purge`. */
  async function purgeTick(at: Date = deps.now()): Promise<number> {
    const environments = await environmentsWith(
      'checkout_purge',
      sql`c.status in ('expired', 'completed')`,
    );
    let total = 0;
    for (const environment of environments) {
      total += await inScope(environment, () => purgeEnvironment(at));
    }
    return total;
  }

  /** §8.12 `checkout.abandoned`: one episode of an inactive checkout. */
  async function abandon(context: OperationContext, row: CheckoutRow, at: Date, ttlDays: number) {
    const decimals = await currencyDecimals(row.currency);
    const money = (value: string) => formatDecimal(unitsOf(value), decimals);
    const lines = await db
      .select()
      .from(schema.checkoutLine)
      .where(
        and(eq(schema.checkoutLine.checkout_id, row.id), eq(schema.checkoutLine.is_gift, false)),
      )
      .orderBy(schema.checkoutLine.sort_index);
    const link = await recoveryLink(row, 'email', {
      master: deps.recoveryKey,
      ttlDays,
      now: at,
      production: context.environment?.kind === 'production',
    });
    const [updated] = await db
      .update(schema.checkout)
      .set({
        abandoned_at: at,
        last_abandoned_at: at,
        abandoned_count: sql`${schema.checkout.abandoned_count} + 1`,
      })
      .where(eq(schema.checkout.id, row.id))
      .returning();
    const current = updated ?? row;
    await emitCheckoutEvent(context, 'checkout.abandoned', current, {
      checkout_id: encodePublicId('chk', current.id),
      channel_id: encodePublicId('chn', current.channel_id),
      customer_id: current.customer_id === null ? null : encodePublicId('cus', current.customer_id),
      email: current.email,
      locale: current.locale,
      currency: current.currency,
      lines: lines.map((line) => ({
        line_id: encodePublicId('chl', line.id),
        variant_id: line.variant_id === null ? null : encodePublicId('var', line.variant_id),
        product_name: line.product_name,
        variant_name: line.variant_name,
        sku: line.sku,
        quantity: line.quantity,
        unit_price: money(line.unit_price_gross_amount),
        total: money(line.total_gross_amount),
      })),
      subtotal: money(current.subtotal_gross_amount),
      total_gross: money(current.total_gross_amount),
      recovery_url: link.url,
      episode: current.abandoned_count,
      inactive_minutes: Math.floor((at.getTime() - current.last_activity_at.getTime()) / 60_000),
    });
  }

  /** The abandonment candidates of the environment in scope, per channel settings. */
  async function abandonEnvironment(context: OperationContext, at: Date): Promise<number> {
    const channels = await db
      .selectDistinct({ id: schema.checkout.channel_id })
      .from(schema.checkout)
      .where(
        and(eq(schema.checkout.status, 'active'), sql`${schema.checkout.abandoned_at} is null`),
      );
    let count = 0;
    for (const channel of channels) {
      const settings = await loadCheckoutSettings(channel.id);
      if (!settings.abandonment_enabled) continue;
      const inactiveSince = new Date(
        at.getTime() - settings.abandonment_threshold_minutes * 60_000,
      );
      const cooldownSince = new Date(
        at.getTime() - settings.abandonment_reemit_cooldown_hours * HOUR_MS,
      );
      const due = await db
        .select({ id: schema.checkout.id })
        .from(schema.checkout)
        .where(
          and(
            eq(schema.checkout.channel_id, channel.id),
            eq(schema.checkout.status, 'active'),
            sql`${schema.checkout.abandoned_at} is null`,
            sql`${schema.checkout.last_activity_at} < ${inactiveSince.toISOString()}::timestamptz`,
            sql`(${schema.checkout.email} is not null or ${schema.checkout.customer_id} is not null)`,
            sql`${schema.checkout.total_gross_amount} >= ${settings.abandonment_min_value_amount}`,
            sql`${schema.checkout.abandoned_count} < ${settings.abandonment_max_episodes}`,
            sql`(${schema.checkout.last_abandoned_at} is null
                 or ${schema.checkout.last_abandoned_at} <= ${cooldownSince.toISOString()}::timestamptz)`,
            sql`exists (select 1 from checkout_line l where l.checkout_id = ${schema.checkout.id}
                 and not l.is_gift)`,
          ),
        )
        .orderBy(schema.checkout.last_activity_at)
        .limit(BATCH);
      for (const { id } of due) {
        const done = await db.transaction(async () => {
          const [row] = await db
            .select()
            .from(schema.checkout)
            .where(eq(schema.checkout.id, id))
            .for('update', { skipLocked: true });
          if (!row || row.status !== 'active' || row.abandoned_at !== null) return false;
          await abandon(context, row, at, settings.recovery_token_ttl_days);
          return true;
        });
        if (done) count += 1;
      }
    }
    return count;
  }

  /** One run of `checkout.abandon`. */
  async function abandonTick(at: Date = deps.now()): Promise<number> {
    const environments = await environmentsWith(
      'checkout_abandonment',
      sql`c.status = 'active' and c.abandoned_at is null`,
    );
    let total = 0;
    for (const environment of environments) {
      total += await inScope(environment, (context) => abandonEnvironment(context, at));
    }
    return total;
  }

  return { expireTick, purgeTick, abandonTick };
}
