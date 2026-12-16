import {
  ApiError,
  paymentError,
  type paymentTransactionCreateManual,
  type paymentTransactionMarkAsPaid,
  type paymentTransactionRecordRefund,
} from '@commerce/contracts';
import { db, newId, schema, sql } from '@commerce/db';
import { environmentOf, invalid, notFound, writeAudit } from '../attributes/support.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { parseAmount, toNumeric } from './money.js';
import { OfflinePayments, recordedBy, type MarkPaidInput } from './offline.js';
import type { PaymentsDependencies, PaymentTarget } from './ports.js';
import { loadChannelSettings } from './settings.js';
import { findGateway, pgCode, txnId, uuidOf, type GatewayRow } from './support.js';
import {
  amountsOf,
  presentTransaction,
  type PaymentLedger,
  type TransactionRow,
} from './transactions.js';

// F16 §9.4 offline payment operations (slice F16.6): mark as paid (BR-F16-31), manual refunds
// recorded by staff (§8.8) and manual transactions (`create_manual`).

/** The offline method type of a manual gateway's settings. */
const methodTypeOf = (settings: Record<string, unknown> | null) =>
  typeof settings?.['method_type'] === 'string' ? settings['method_type'] : 'other_offline';

type ProofInput = { proof_asset_id?: string | undefined };

/** The proof asset's uuid; the FK on `proof_asset_id` checks that it exists. */
function proofOf(input: ProofInput): string | null {
  if (input.proof_asset_id === undefined) return null;
  const id = uuidOf('ast', input.proof_asset_id);
  if (id === undefined) throw notFound('proof_asset_id');
  return id;
}

/** A missing proof asset is a foreign key violation of the write. */
async function withProof<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (error) {
    if (pgCode(error) === '23503') throw notFound('proof_asset_id');
    throw error;
  }
}

export function offlineHandlers(deps: PaymentsDependencies, ledger: PaymentLedger) {
  const offline = new OfflinePayments(deps, ledger);

  async function find(context: OperationContext, ref: string, field: string) {
    const environment = environmentOf(context);
    const id = uuidOf('txn', ref);
    const row = id === undefined ? undefined : await ledger.load(id, true);
    if (!row || row.environment_id !== environment.id) throw notFound(field);
    return row;
  }

  /** BR-F16-31: the channel allows it, and the proof is there when the channel requires one. */
  async function assertMarkable(channelId: string, proof: string | null): Promise<void> {
    const settings = await loadChannelSettings(channelId);
    if (!settings.allow_mark_as_paid) throw paymentError('MARK_AS_PAID_DISABLED');
    if (settings.require_proof_for_mark_as_paid && proof === null) {
      throw paymentError('PROOF_REQUIRED', 'proof_asset_id');
    }
  }

  async function targetOf(input: {
    order_id?: string | undefined;
    checkout_id?: string | undefined;
  }): Promise<PaymentTarget> {
    if ((input.order_id === undefined) === (input.checkout_id === undefined)) {
      throw invalid('order_id', 'exactly_one_of', { fields: ['order_id', 'checkout_id'] });
    }
    if (input.order_id !== undefined) {
      const id = uuidOf('ord', input.order_id);
      const target = id === undefined ? null : await deps.targets.order(id);
      if (!target) throw notFound('order_id');
      return target;
    }
    const id = uuidOf('chk', input.checkout_id as string);
    const target = id === undefined ? null : await deps.targets.checkout(id);
    if (!target) throw notFound('checkout_id');
    return target;
  }

  /** The manual gateway of a manual transaction: the one named, else the one of the method type. */
  async function manualGateway(
    environmentId: string,
    ref: string | undefined,
    methodType: string,
  ): Promise<GatewayRow> {
    if (ref !== undefined) {
      const gateway = await findGateway(environmentId, ref, { field: 'gateway_id' });
      if (gateway.kind !== 'manual') throw invalid('gateway_id', 'not_manual');
      return gateway;
    }
    const rows = await db
      .select()
      .from(schema.paymentGatewayConfig)
      .where(
        sql`${schema.paymentGatewayConfig.kind} = 'manual'
          and ${schema.paymentGatewayConfig.status} = 'active'
          and ${schema.paymentGatewayConfig.deleted_at} is null`,
      )
      .orderBy(schema.paymentGatewayConfig.created_at);
    const gateway =
      rows.find((row) => row.manual_settings?.['method_type'] === methodType) ?? rows[0];
    if (!gateway) throw invalid('gateway_id', 'no_manual_gateway');
    return gateway;
  }

  /** `create_manual`: a manual transaction with its success event (no request: money is in). */
  async function createManual(
    context: OperationContext,
    target: PaymentTarget,
    gateway: GatewayRow,
    input: {
      methodType: string;
      name: string | null;
      amount: bigint;
      eventType: 'charge_success' | 'authorization_success';
      reference: string | null;
      reason: string;
      proof: string | null;
      paidAt: Date | null;
    },
  ): Promise<TransactionRow> {
    const environment = environmentOf(context);
    const id = newId();
    const actor = context.principal.actor;
    const [row] = await withProof(() =>
      db
        .insert(schema.paymentTransaction)
        .values({
          id,
          environment_id: environment.id,
          checkout_id: target.kind === 'checkout' ? target.id : null,
          order_id: target.kind === 'order' ? target.id : null,
          channel_id: target.channelId,
          customer_id: target.customerId,
          gateway_config_id: gateway.id,
          kind: 'manual',
          method_type: input.methodType,
          name: input.name ?? gateway.name,
          merchant_reference: txnId(id),
          payment_reference:
            input.reference !== null && input.reference.length <= 35 ? input.reference : null,
          currency: target.currency,
          flow: input.eventType === 'authorization_success' ? 'authorization' : 'charge',
          is_test: gateway.mode === 'test',
          initiated_by: 'merchant',
          requested_amount: toNumeric(input.amount),
          reason: input.reason,
          proof_asset_id: input.proof,
          created_by_type: actor.type as TransactionRow['created_by_type'],
          created_by_id: actor.id,
          updated_by_type: actor.type as TransactionRow['updated_by_type'],
          updated_by_id: actor.id,
        })
        .returning(),
    );
    if (!row) throw new ApiError({ code: 'INTERNAL' });
    await ledger.created(context, row);
    const { transaction } = await ledger.append(context, row, [
      {
        type: input.eventType,
        amount: input.amount,
        psp_reference: input.reference,
        ...recordedBy(context),
        message: input.reason,
        occurred_at: input.paidAt ?? deps.now(),
      },
    ]);
    await writeAudit(deps.audit, context, {
      operation: 'payment_transaction.create_manual',
      action: 'create',
      resource: { type: 'payment_transaction', id: transaction.id, display: transaction.name },
      after: transaction,
      context: { reason: input.reason, reference: input.reference },
    });
    return transaction;
  }

  return {
    markAsPaid: (async (input, context) => {
      const environment = environmentOf(context);
      if ((input.transaction_id === undefined) === (input.order_id === undefined)) {
        throw invalid('transaction_id', 'exactly_one_of', {
          fields: ['transaction_id', 'order_id'],
        });
      }
      const proof = proofOf(input);
      const mark: MarkPaidInput = {
        amount: input.amount === undefined ? null : parseAmount(input.amount),
        reference: input.reference,
        proofAssetId: proof,
        paidAt: input.paid_at === undefined ? null : new Date(input.paid_at),
      };
      let before: TransactionRow;
      let after: TransactionRow;
      if (input.transaction_id !== undefined) {
        before = await find(context, input.transaction_id, 'transaction_id');
        await assertMarkable(before.channel_id, proof);
        if (before.kind !== 'manual') {
          throw paymentError('ACTION_NOT_AVAILABLE', 'transaction_id', { reason: 'not_offline' });
        }
        const row = before;
        after = await withProof(() => offline.markPaid(context, row, mark));
      } else {
        const target = await targetOf({ order_id: input.order_id });
        await assertMarkable(target.channelId, proof);
        const [awaiting] = await db
          .select()
          .from(schema.paymentTransaction)
          .where(
            sql`${schema.paymentTransaction.order_id} = ${target.id}
              and ${schema.paymentTransaction.kind} = 'manual'
              and ${schema.paymentTransaction.charge_pending_amount} > 0`,
          )
          .orderBy(schema.paymentTransaction.created_at)
          .limit(1)
          .for('update');
        if (awaiting) {
          before = awaiting;
          after = await withProof(() => offline.markPaid(context, awaiting, mark));
        } else {
          // §17 Q4: marking an order paid without an awaited offline payment records a manual one.
          const { statuses } = await ledger.summary(target);
          const outstanding = target.entitled - statuses.charged;
          if (outstanding <= 0n && mark.amount === null) {
            throw paymentError('ALREADY_PAID', 'order_id');
          }
          const amount = mark.amount ?? outstanding;
          if (amount <= 0n) throw invalid('amount', 'positive');
          const gateway = await manualGateway(environment.id, undefined, 'other_offline');
          return presentTransaction(
            await createManual(context, target, gateway, {
              methodType: methodTypeOf(gateway.manual_settings),
              name: null,
              amount,
              eventType: 'charge_success',
              reference: input.reference,
              reason: 'mark_as_paid',
              proof,
              paidAt: mark.paidAt,
            }),
          );
        }
      }
      await writeAudit(deps.audit, context, {
        operation: 'payment_transaction.mark_as_paid',
        action: 'update',
        resource: { type: 'payment_transaction', id: after.id, display: after.name },
        before,
        after,
        context: { reference: input.reference, proof_asset_id: proof },
      });
      return presentTransaction(after);
    }) satisfies OperationHandler<typeof paymentTransactionMarkAsPaid>,

    recordRefund: (async (input, context) => {
      const row = await find(context, input.id, 'id');
      const granted = input.granted_refund_id ? uuidOf('rfd', input.granted_refund_id) : null;
      if (input.granted_refund_id && granted === undefined) throw notFound('granted_refund_id');
      const proof = proofOf(input);
      const amount = parseAmount(input.amount);
      const amounts = amountsOf(row);
      const available = amounts.charged - amounts.refundPending;
      if (amount <= 0n || amount > available) {
        throw paymentError('AMOUNT_GREATER_THAN_AVAILABLE', 'amount', {
          available: toNumeric(available > 0n ? available : 0n),
        });
      }
      const { transaction } = await withProof(() =>
        ledger.append(
          context,
          row,
          [
            {
              type: 'refund_success',
              amount,
              psp_reference: input.reference,
              ...recordedBy(context),
              message: input.reason ?? input.reference,
              granted_refund_id: granted ?? null,
            },
          ],
          proof === null ? {} : { proof_asset_id: proof },
        ),
      );
      if (granted) {
        await deps.orderRefunds.executionUpdated(granted, {
          succeeded: amount,
          pending: 0n,
          failed: 0n,
        });
      }
      await writeAudit(deps.audit, context, {
        operation: 'payment_transaction.record_refund',
        action: 'update',
        resource: { type: 'payment_transaction', id: row.id, display: row.name },
        before: row,
        after: transaction,
        context: {
          amount: toNumeric(amount),
          reference: input.reference,
          ...(input.reason ? { reason: input.reason } : {}),
        },
      });
      return presentTransaction(transaction);
    }) satisfies OperationHandler<typeof paymentTransactionRecordRefund>,

    createManual: (async (input, context) => {
      const environment = environmentOf(context);
      const target = await targetOf(input);
      const amount = parseAmount(input.amount);
      if (amount <= 0n) throw invalid('amount', 'positive');
      const proof = proofOf(input);
      const gateway = await manualGateway(environment.id, input.gateway_id, input.method_type);
      if (input.event_type === 'charge_success') await assertMarkable(target.channelId, proof);
      return presentTransaction(
        await createManual(context, target, gateway, {
          methodType: input.method_type,
          name: input.name ?? null,
          amount,
          eventType: input.event_type,
          reference: input.reference ?? null,
          reason: input.reason,
          proof,
          paidAt: input.paid_at === undefined ? null : new Date(input.paid_at),
        }),
      );
    }) satisfies OperationHandler<typeof paymentTransactionCreateManual>,
  };
}
