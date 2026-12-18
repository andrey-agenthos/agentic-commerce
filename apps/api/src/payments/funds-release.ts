import { ApiError } from '@commerce/contracts';
import { db, runCrossEnv, runInScope, schema, sql } from '@commerce/db';
import type { EventContext } from '../attributes/support.js';
import { PaymentActions } from './actions.js';
import { parseAmount } from './money.js';
import type { PaymentsDependencies } from './ports.js';
import { loadChannelSettings } from './settings.js';
import type { PaymentLedger, TransactionRow } from './transactions.js';
import { systemContext } from './webhooks.js';

// F16 §8.9 funds release for unfinished checkouts (slice F16.7). The worker schedules
// `payments.release_funds` every 15 minutes. A checkout's transactions that are not attached to an
// order are released once the checkout (active or expired, no order) has been inactive for the
// channel's `checkout_ttl_before_releasing_funds_hours`: authorizations are cancelled, charges
// refunded (reason `checkout_not_completed`). F15 calls `releaseCheckout` on expiry; it is a no-op
// until the TTL has passed. Checkout facts come from F15 through `PaymentTargets.checkout`.
// Manual (offline) transactions are left to F16.6's own cancellation.

export const PAYMENTS_RELEASE_FUNDS_JOB = 'payments.release_funds';
const HOUR_MS = 60 * 60 * 1000;
const RELEASABLE = new Set(['active', 'expired']);

export class FundsRelease {
  readonly #actions: PaymentActions;

  constructor(
    private readonly deps: PaymentsDependencies,
    private readonly ledger: PaymentLedger,
  ) {
    this.#actions = new PaymentActions(deps, ledger);
  }

  /** Open amounts of a transaction: authorized to cancel, charged and not yet refunded. */
  #open(row: TransactionRow) {
    const authorized = parseAmount(row.authorized_amount) - parseAmount(row.cancel_pending_amount);
    const refundable =
      parseAmount(row.charged_amount) -
      parseAmount(row.refunded_amount) -
      parseAmount(row.refund_pending_amount);
    return { authorized, refundable };
  }

  /**
   * Releases the funds of one checkout when the channel allows it and the TTL has passed; returns
   * the number of requests sent. Runs in the checkout's environment scope.
   */
  async releaseCheckout(context: EventContext, checkoutId: string, now: Date): Promise<number> {
    const target = await this.deps.targets.checkout(checkoutId);
    if (!target || !RELEASABLE.has(target.status) || target.orderId) return 0;
    const settings = await loadChannelSettings(target.channelId);
    if (!settings.release_funds_for_unfinished_checkouts) return 0;
    const lastActivity = target.lastActivityAt ?? null;
    const ttl = settings.checkout_ttl_before_releasing_funds_hours * HOUR_MS;
    if (lastActivity === null || lastActivity.getTime() > now.getTime() - ttl) return 0;
    const cutoff = settings.release_funds_cutoff_at;
    if (cutoff !== null && (target.createdAt ?? now).getTime() < cutoff.getTime()) return 0;

    const transactions = await db
      .select()
      .from(schema.paymentTransaction)
      .where(
        sql`${schema.paymentTransaction.checkout_id} = ${checkoutId}
          and ${schema.paymentTransaction.order_id} is null
          and ${schema.paymentTransaction.kind} <> 'manual'`,
      )
      .orderBy(schema.paymentTransaction.created_at, schema.paymentTransaction.id);
    let sent = 0;
    for (const row of transactions) {
      const open = this.#open(row);
      const steps: { action: 'cancel' | 'refund'; amount: bigint | null }[] = [];
      if (open.authorized > 0n && row.available_actions.includes('cancel')) {
        steps.push({ action: 'cancel', amount: null });
      }
      if (open.refundable > 0n && row.available_actions.includes('refund')) {
        steps.push({ action: 'refund', amount: open.refundable });
      }
      for (const step of steps) {
        try {
          const outcome = await this.#actions.request(context, row.id, {
            ...step,
            reason: step.action === 'refund' ? 'checkout_not_completed' : null,
          });
          sent += 1;
          if (outcome.result === 'failure') {
            await this.ledger.flagAttention(context, outcome.transaction, 'release_failed', {
              message: step.action,
            });
          }
        } catch (error) {
          if (!(error instanceof ApiError)) throw error;
          const current = (await this.ledger.load(row.id, true)) ?? row;
          await this.ledger.flagAttention(context, current, 'release_failed', {
            message: step.action,
          });
        }
      }
    }
    return sent;
  }

  /** The §8.9 job: checkouts with unattached open amounts, across environments. */
  async tick(limit = 500): Promise<number> {
    const now = this.deps.now();
    const due = await runCrossEnv('payment_release_funds', async () => {
      const rows = await db.execute<{
        checkout_id: string;
        environment_id: string;
        organization_id: string;
      }>(sql`select distinct t.checkout_id, t.environment_id, e.organization_id
        from payment_transaction t join environment e on e.id = t.environment_id
        where t.checkout_id is not null and t.order_id is null and t.kind <> 'manual'
          and t.cancel_pending_amount = 0 and t.refund_pending_amount = 0
          and (t.authorized_amount > 0 or t.charged_amount > t.refunded_amount)
        limit ${limit}`);
      return rows.rows;
    });
    let sent = 0;
    for (const row of due) {
      const scope = { environmentId: row.environment_id, organizationId: row.organization_id };
      sent += await runInScope({ kind: 'environment', ...scope }, () =>
        db.transaction(() => this.releaseCheckout(systemContext(), row.checkout_id, now)),
      );
    }
    return sent;
  }
}
