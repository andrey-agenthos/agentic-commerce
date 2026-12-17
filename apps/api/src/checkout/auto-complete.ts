import { randomUUID } from 'node:crypto';
import { ApiError, encodePublicId } from '@commerce/contracts';
import { and, db, eq, runCrossEnv, runInScope, schema, sql } from '@commerce/db';
import type { OperationContext } from '../gateway/handlers.js';
import { formatDecimal } from '../taxes/engine/money.js';
import type { completionHandler } from './complete.js';
import { currencyDecimals } from './pricing/pipeline.js';
import { unitsOf } from './pricing/steps.js';
import { loadCheckoutSettings } from './settings.js';
import { emitCheckoutEvent, type CheckoutRow } from './store.js';

// F15 §8.9 automatic completion (slice F15.9): after every F16 payment status change the checkout
// announces a crossing into full authorization / charge (`checkout.fully_*`, once per crossing) and,
// when the channel allows it and the payment requirement is met, schedules `auto_complete_at`. The
// worker's `checkout.auto_complete` tick (every 30 s, processed by the API) completes due checkouts
// as `completed_by: auto`; a failure clears the schedule, records `last_completion_error` and emits
// `checkout.completion_failed` for staff (F16 releases the funds after its grace period).

export const AUTO_COMPLETE_JOB = 'checkout.auto_complete';
/** Due checkouts completed per environment and tick. */
const BATCH = 100;

type Complete = ReturnType<typeof completionHandler>['complete'];

/** The system actor of payment callbacks (events only). */
const callbackContext = (): OperationContext =>
  ({
    requestId: `req_${randomUUID()}`,
    principal: { actor: { type: 'system', id: null } },
  }) as unknown as OperationContext;

/** The system context of the auto-complete job in one environment (order creation needs it). */
export function jobContext(environment: {
  id: string;
  organization_id: string;
  store_id: string;
  type: string;
}): OperationContext {
  return {
    requestId: `req_${randomUUID()}`,
    operation: AUTO_COMPLETE_JOB,
    inputHash: '',
    principal: {
      actor: { type: 'system', id: null },
      organizationId: environment.organization_id,
      environmentId: environment.id,
      environmentAccess: 'all',
      permissions: new Set<string>(),
    },
    scope: {
      kind: 'environment',
      organizationId: environment.organization_id,
      environmentId: environment.id,
    },
    environment: {
      id: environment.id,
      organizationId: environment.organization_id,
      storeId: environment.store_id,
      kind: environment.type,
      status: 'active',
    },
    apiVersion: '',
    request: { ip: null, userAgent: null },
    response: { headers: {} },
  } as unknown as OperationContext;
}

/**
 * §8.9: whether the cached payment of a checkout meets the channel's completion requirement
 * (§8.8 step 5, pending payments excluded). `none` still needs the amount covered: a checkout is
 * only completed automatically because a payment arrived.
 */
function requirementMet(
  row: CheckoutRow,
  requirement: 'none' | 'full_authorization' | 'full_charge',
): boolean {
  const due = unitsOf(row.amount_due_amount);
  if (due <= 0n) return false;
  const charged = unitsOf(row.charged_amount);
  const authorized = unitsOf(row.authorized_amount);
  return requirement === 'full_charge' ? charged >= due : authorized + charged >= due;
}

export function autoCompletion(complete: Complete, now: () => Date) {
  /**
   * F16 `on_payment_status_changed`, after the cached statuses were written (`before` is the row
   * before that write). Runs in the payment's transaction and environment scope.
   */
  async function afterPaymentStatus(before: CheckoutRow, after: CheckoutRow): Promise<void> {
    const context = callbackContext();
    const decimals = await currencyDecimals(after.currency);
    const amount = (value: string) => formatDecimal(unitsOf(value), decimals);
    const checkoutId = encodePublicId('chk', after.id);
    if (before.authorize_status !== 'full' && after.authorize_status === 'full') {
      await emitCheckoutEvent(context, 'checkout.fully_authorized', after, {
        checkout_id: checkoutId,
        amount_due: amount(after.amount_due_amount),
        authorized: amount(after.authorized_amount),
      });
    }
    if (before.charge_status !== 'full' && after.charge_status === 'full') {
      await emitCheckoutEvent(context, 'checkout.fully_paid', after, {
        checkout_id: checkoutId,
        amount_due: amount(after.amount_due_amount),
        charged: amount(after.charged_amount),
      });
    }
    if (after.status !== 'active' || after.auto_complete_at !== null) return;
    const settings = await loadCheckoutSettings(after.channel_id);
    if (!settings.auto_complete_enabled) return;
    const cutoff = settings.auto_complete_cutoff_at;
    if (cutoff !== null && after.created_at.getTime() < cutoff.getTime()) return;
    if (!requirementMet(after, settings.completion_payment_requirement)) return;
    await db
      .update(schema.checkout)
      .set({
        auto_complete_at: new Date(now().getTime() + settings.auto_complete_delay_minutes * 60_000),
      })
      .where(eq(schema.checkout.id, after.id));
  }

  /** A failed automatic completion: no new attempt, the error kept, staff told (§8.9). */
  async function failed(context: OperationContext, row: CheckoutRow, error: unknown) {
    const code = error instanceof ApiError ? (error.items[0]?.code ?? 'ERROR') : 'INTERNAL';
    const message = error instanceof Error ? error.message.slice(0, 500) : String(error);
    const [updated] = await db
      .update(schema.checkout)
      .set({
        auto_complete_at: null,
        last_completion_error: { code, message, at: now().toISOString(), auto: true },
        completion_attempts: sql`${schema.checkout.completion_attempts} + 1`,
      })
      .where(eq(schema.checkout.id, row.id))
      .returning();
    const current = updated ?? row;
    const decimals = await currencyDecimals(current.currency);
    await emitCheckoutEvent(context, 'checkout.completion_failed', current, {
      checkout_id: encodePublicId('chk', current.id),
      channel_id: encodePublicId('chn', current.channel_id),
      auto: true,
      code,
      amount_due: formatDecimal(unitsOf(current.amount_due_amount), decimals),
    });
  }

  /** Completes the due checkouts of the environment in scope. */
  async function runEnvironment(context: OperationContext, at: Date): Promise<number> {
    const due = await db
      .select({ id: schema.checkout.id })
      .from(schema.checkout)
      .where(
        and(
          eq(schema.checkout.status, 'active'),
          sql`${schema.checkout.auto_complete_at} <= ${at.toISOString()}::timestamptz`,
        ),
      )
      .orderBy(schema.checkout.auto_complete_at)
      .limit(BATCH);
    let completed = 0;
    for (const { id } of due) {
      const attempt: { row: CheckoutRow | null } = { row: null };
      try {
        await db.transaction(async () => {
          const [row] = await db
            .select()
            .from(schema.checkout)
            .where(eq(schema.checkout.id, id))
            .for('update', { skipLocked: true });
          if (
            !row ||
            row.status !== 'active' ||
            row.auto_complete_at === null ||
            row.auto_complete_at.getTime() > at.getTime()
          ) {
            return;
          }
          attempt.row = row;
          await complete(context, row, {}, 'auto');
          completed += 1;
        });
      } catch (error) {
        const row = attempt.row;
        if (row === null) {
          console.error(`${AUTO_COMPLETE_JOB}: checkout ${id}`, error);
          continue;
        }
        await db.transaction(() => failed(context, row, error));
      }
    }
    return completed;
  }

  /** One run of the job: every environment with checkouts due. */
  async function tick(at: Date = now()): Promise<number> {
    const environments = await runCrossEnv('checkout_auto_complete', async () => {
      const found = await db.execute<{
        id: string;
        organization_id: string;
        store_id: string;
        type: string;
      }>(sql`
        select e.id, e.organization_id, e.store_id, e.type from environment e
        where exists (select 1 from checkout c where c.environment_id = e.id
          and c.status = 'active' and c.auto_complete_at <= ${at.toISOString()}::timestamptz)
        limit 500`);
      return found.rows;
    });
    let total = 0;
    for (const environment of environments) {
      total += await runInScope(
        {
          kind: 'environment',
          organizationId: environment.organization_id,
          environmentId: environment.id,
        },
        () => runEnvironment(jobContext(environment), at),
      );
    }
    return total;
  }

  return { afterPaymentStatus, tick };
}
