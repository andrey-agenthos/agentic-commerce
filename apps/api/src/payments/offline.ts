import { ApiError, paymentError } from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import type { EventContext } from '../attributes/support.js';
import type { PaymentStatuses } from './ledger.js';
import { offlineTerms, type OfflineContext } from './manual-settings.js';
import { currencyDecimals, formatAmount, parseAmount } from './money.js';
import type { PaymentsDependencies, PaymentTarget } from './ports.js';
import { chkId, cusId, ordId } from './support.js';
import type {
  NewEvent,
  PaymentLedger,
  TransactionEventRow,
  TransactionRow,
} from './transactions.js';

// F16 §6.4 offline payments (slice F16.6): the offline branch of the session (§8.7: instructions,
// payment reference, due date), mark as paid (BR-F16-31), manual refunds (§8.8), the cancel of an
// offline payment that never arrives (BR-F16-32) and the reference rendered again when a checkout
// becomes an order (§9.7 `payment.transactions_reassign_to_order`).

/** The actor columns of an event recorded by `context`: staff, or the system. */
export function recordedBy(context: EventContext) {
  const actor = context.principal.actor;
  const system = actor.type === 'system' || actor.type === 'automation';
  return {
    source: system ? ('system' as const) : ('staff' as const),
    created_by_type: actor.type as TransactionEventRow['created_by_type'],
    created_by_id: actor.id,
  };
}

/** §5.1.3 the context a reference is rendered from. */
export function offlineContextOf(target: PaymentTarget, now: Date): OfflineContext {
  return {
    orderNumber: target.kind === 'order' ? (target.number ?? null) : null,
    orderId: target.kind === 'order' ? ordId(target.id) : null,
    checkoutId: target.kind === 'checkout' ? chkId(target.id) : null,
    customerId: target.customerId ? cusId(target.customerId) : null,
    now,
  };
}

/**
 * The offline terms of a transaction: what is stored on it (`payment_reference`,
 * `payment_due_at`, `method_details.offline`) and the `display_info` action of §8.7.
 */
export async function offlineDisplay(
  settings: Record<string, unknown>,
  context: OfflineContext,
  amount: bigint,
  currency: string,
  channelInstructions: unknown,
) {
  const money = { amount: formatAmount(amount, await currencyDecimals(currency)), currency };
  const terms = offlineTerms(settings, context, money);
  const dueAt = terms.dueAt?.toISOString() ?? null;
  return {
    changes: {
      payment_reference: terms.paymentReference,
      payment_due_at: terms.dueAt,
      method_details: {
        type:
          typeof settings['method_type'] === 'string' ? settings['method_type'] : 'other_offline',
        offline: {
          payment_reference: terms.paymentReference,
          due_at: dueAt,
          instructions_rendered: terms.instructions,
        },
      },
    } satisfies Partial<typeof schema.paymentTransaction.$inferInsert>,
    action: {
      type: 'display_info',
      data: {
        method_type: settings['method_type'] ?? null,
        instructions: terms.instructions,
        channel_instructions: channelInstructions ?? null,
        bank_account: terms.bankAccount,
        payment_reference: terms.paymentReference,
        due_at: dueAt,
        amount: money.amount,
        currency,
      },
    },
  };
}

/** The open charge request of an offline transaction (the newest one without a result). */
export async function openChargeRequest(
  row: TransactionRow,
): Promise<TransactionEventRow | undefined> {
  const [request] = await db
    .select()
    .from(schema.paymentTransactionEvent)
    .where(
      sql`${schema.paymentTransactionEvent.transaction_id} = ${row.id}
        and ${schema.paymentTransactionEvent.type} = 'charge_request'
        and not exists (select 1 from payment_transaction_event r
          where r.transaction_id = ${row.id} and r.related_event_id = ${schema.paymentTransactionEvent.id}
            and r.type in ('charge_success', 'charge_failure', 'cancel_success'))`,
    )
    .orderBy(sql`${schema.paymentTransactionEvent.created_at} desc`)
    .limit(1);
  return request;
}

/** The last `display_info` action of a transaction (to keep showing it after a partial payment). */
async function lastAction(row: TransactionRow): Promise<Record<string, unknown> | null> {
  const [event] = await db
    .select()
    .from(schema.paymentTransactionEvent)
    .where(
      sql`${schema.paymentTransactionEvent.transaction_id} = ${row.id}
        and ${schema.paymentTransactionEvent.type} = 'charge_action_required'`,
    )
    .orderBy(sql`${schema.paymentTransactionEvent.created_at} desc`)
    .limit(1);
  return event?.action ?? null;
}

export type MarkPaidInput = {
  amount: bigint | null;
  reference: string;
  proofAssetId: string | null;
  paidAt: Date | null;
};

export class OfflinePayments {
  constructor(
    private readonly deps: PaymentsDependencies,
    private readonly ledger: PaymentLedger,
  ) {}

  /**
   * BR-F16-31 on one transaction: a `charge_success` by staff for `amount` (default: what is still
   * awaited). Less than awaited leaves the rest pending as a new charge request with the same
   * instructions; more leaves the order overcharged (E17).
   */
  async markPaid(
    context: EventContext,
    row: TransactionRow,
    input: MarkPaidInput,
  ): Promise<TransactionRow> {
    const request = await openChargeRequest(row);
    const awaited = parseAmount(row.charge_pending_amount);
    if (!request || awaited === 0n) throw paymentError('ALREADY_PAID', 'transaction_id');
    const amount = input.amount ?? awaited;
    if (amount <= 0n) throw new ApiError({ code: 'INVALID', field: 'amount' });
    const by = recordedBy(context);
    const events: NewEvent[] = [
      {
        type: 'charge_success',
        amount,
        psp_reference: input.reference.slice(0, 512),
        related_event_id: request.id,
        ...by,
        message: input.reference.slice(0, 1000),
        occurred_at: input.paidAt ?? this.deps.now(),
      },
    ];
    const pendingRequest = request.amount === null ? awaited : parseAmount(request.amount);
    if (amount < pendingRequest) {
      const action = await lastAction(row);
      events.push(
        { type: 'charge_request', amount: pendingRequest - amount, ...by },
        {
          type: 'charge_action_required',
          amount: pendingRequest - amount,
          ...by,
          action,
        },
      );
    }
    const { transaction } = await this.ledger.append(context, row, events, {
      ...(input.proofAssetId ? { proof_asset_id: input.proofAssetId } : {}),
    });
    // The remainder's action event answers the new request (§8.2 matching by time and amount).
    return transaction;
  }

  /**
   * BR-F16-32: the money of an offline transaction never arrived (order cancelled or expired, or
   * staff cancel): a `cancel_success` settles the open charge request; no PSP is called.
   */
  async cancelPending(
    context: EventContext,
    row: TransactionRow,
    reason: string | null = null,
  ): Promise<TransactionRow> {
    const request = await openChargeRequest(row);
    const awaited = parseAmount(row.charge_pending_amount);
    if (row.kind !== 'manual' || !request || awaited === 0n) {
      throw paymentError('ACTION_NOT_AVAILABLE', undefined, {
        action: 'cancel',
        available_actions: row.available_actions,
      });
    }
    const { transaction } = await this.ledger.append(context, row, [
      {
        type: 'cancel_success',
        amount: request.amount === null ? awaited : parseAmount(request.amount),
        related_event_id: request.id,
        ...recordedBy(context),
        message: reason,
      },
    ]);
    return transaction;
  }

  /** BR-F16-32 for F18 (`order.cancelled` / `order.expired`): cancels every awaited offline payment. */
  async cancelForOrder(context: EventContext, orderId: string): Promise<TransactionRow[]> {
    const rows = await db
      .select()
      .from(schema.paymentTransaction)
      .where(
        sql`${schema.paymentTransaction.order_id} = ${orderId}
          and ${schema.paymentTransaction.kind} = 'manual'
          and ${schema.paymentTransaction.charge_pending_amount} > 0`,
      )
      .orderBy(schema.paymentTransaction.created_at)
      .for('update');
    const out: TransactionRow[] = [];
    for (const row of rows) out.push(await this.cancelPending(context, row, 'order_cancelled'));
    return out;
  }

  /**
   * §9.7 `payment.transactions_reassign_to_order` with the offline references rendered again with
   * the order number (and the due date counted from completion).
   */
  async reassignToOrder(checkoutId: string, orderId: string): Promise<PaymentStatuses | null> {
    return this.ledger.reassignToOrder(checkoutId, orderId);
  }

  /** §9.7 `payment.mark_as_paid` for F18 (`order.mark_as_paid`). */
  async markOrderPaid(
    context: EventContext,
    orderId: string,
    input: MarkPaidInput,
  ): Promise<TransactionRow> {
    const [row] = await db
      .select()
      .from(schema.paymentTransaction)
      .where(
        sql`${schema.paymentTransaction.order_id} = ${orderId}
          and ${schema.paymentTransaction.kind} = 'manual'
          and ${schema.paymentTransaction.charge_pending_amount} > 0`,
      )
      .orderBy(schema.paymentTransaction.created_at)
      .limit(1)
      .for('update');
    if (!row) throw paymentError('ALREADY_PAID', 'order_id', { order_id: ordId(orderId) });
    return this.markPaid(context, row, input);
  }
}
