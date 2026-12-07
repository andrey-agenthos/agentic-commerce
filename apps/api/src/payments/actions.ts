import { ApiError, paymentError } from '@commerce/contracts';
import type { EventContext } from '../attributes/support.js';
import type { LedgerAction } from './ledger.js';
import { parseAmount } from './money.js';
import { ExtensionTimeout, type ActionResponse, type PaymentsDependencies } from './ports.js';
import {
  actionBlock,
  ACTION_TIMEOUT_MS,
  appGatewayRef,
  requestKey,
  withTimeout,
} from './session.js';
import { txnId } from './support.js';
import type {
  NewEvent,
  PaymentLedger,
  TransactionEventRow,
  TransactionRow,
} from './transactions.js';

// F16 §8.6 / §9.6 charge, refund and cancel requested toward a payment app (slice F16.3), as an
// in-process service: the staff operations (F16.5), F18 granted refunds (§8.8) and capture
// triggers call it. The request event's id is the idempotency key toward the app (BR-F16-20).

const REQUEST_TYPE: Record<LedgerAction, NewEvent['type']> = {
  charge: 'charge_request',
  refund: 'refund_request',
  cancel: 'cancel_request',
};

/** The result events an app may answer each action with. */
const RESULT_TYPE: Record<LedgerAction, Partial<Record<string, NewEvent['type']>>> = {
  charge: { CHARGE_SUCCESS: 'charge_success', CHARGE_FAILURE: 'charge_failure' },
  refund: { REFUND_SUCCESS: 'refund_success', REFUND_FAILURE: 'refund_failure' },
  cancel: { CANCEL_SUCCESS: 'cancel_success', CANCEL_FAILURE: 'cancel_failure' },
};

const DECIMAL = /^\d{1,15}(\.\d{1,4})?$/;
/** BR-F16-17: at most 115 % of the authorization with `capture_exceeding_authorization`. */
const EXCEEDING_CAPTURE_PERCENT = 115n;

export type ActionRequest = {
  action: LedgerAction;
  /** 4-decimal units; null: the default of the action (authorized, or refundable). */
  amount: bigint | null;
  grantedRefundId?: string | null;
  reason?: string | null;
};

export type ActionOutcome = {
  transaction: TransactionRow;
  request: TransactionEventRow;
  /** No result yet: deferred by the app, timed out, or failed after the retries (§8.17). */
  pending: boolean;
};

const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

export class PaymentActions {
  constructor(
    private readonly deps: PaymentsDependencies,
    private readonly ledger: PaymentLedger,
  ) {}

  /** BR-F16-17/18/19 on the stored amounts; returns the amount to request. */
  private checkAmount(
    row: TransactionRow,
    capabilities: Record<string, unknown>,
    request: ActionRequest,
  ): bigint {
    if (!row.available_actions.includes(request.action)) {
      throw paymentError('ACTION_NOT_AVAILABLE', undefined, {
        action: request.action,
        available_actions: row.available_actions,
      });
    }
    const authorized = parseAmount(row.authorized_amount);
    const refundable = parseAmount(row.charged_amount) - parseAmount(row.refund_pending_amount);
    if (request.action === 'charge') {
      const amount = request.amount ?? authorized;
      const limit =
        capabilities['capture_exceeding_authorization'] === true
          ? (authorized * EXCEEDING_CAPTURE_PERCENT) / 100n
          : authorized;
      if (amount > limit) throw paymentError('AMOUNT_EXCEEDS_AUTHORIZED', 'amount');
      if (amount < authorized && capabilities['partial_capture'] !== true) {
        throw paymentError('PARTIAL_CAPTURE_NOT_SUPPORTED', 'amount');
      }
      return amount;
    }
    if (request.action === 'refund') {
      const amount = request.amount ?? refundable;
      if (amount > refundable) throw paymentError('AMOUNT_GREATER_THAN_AVAILABLE', 'amount');
      return amount;
    }
    const amount = request.amount ?? authorized;
    if (amount > authorized) throw paymentError('AMOUNT_GREATER_THAN_AVAILABLE', 'amount');
    if (amount < authorized && capabilities['partial_void'] !== true) {
      throw paymentError('ACTION_NOT_AVAILABLE', 'amount', {
        reason: 'partial_void_not_supported',
      });
    }
    return amount;
  }

  /**
   * Appends the request event, then calls `payment.transaction_{action}_requested` with the
   * request id as idempotency key, retrying errors (§8.17: 1 s, 5 s). A deferred (null) answer,
   * a timeout or exhausted retries leave the request pending; the app reports later.
   */
  async request(
    context: EventContext,
    transactionId: string,
    request: ActionRequest,
  ): Promise<ActionOutcome> {
    const row = await this.ledger.load(transactionId, true);
    if (!row) throw new ApiError({ code: 'NOT_FOUND', field: 'id' });
    const gateway = await this.ledger.gatewayOf(row);
    if (gateway.kind !== 'app') {
      throw paymentError('ACTION_NOT_AVAILABLE', undefined, { reason: 'app_gateways_only' });
    }
    const amount = this.checkAmount(row, gateway.capabilities, request);
    if (amount <= 0n) throw paymentError('AMOUNT_GREATER_THAN_AVAILABLE', 'amount');
    const action = await actionBlock(request.action, amount, row.currency, gateway);
    const actor = context.principal.actor;
    const appended = await this.ledger.append(context, row, [
      {
        type: REQUEST_TYPE[request.action],
        amount,
        source: actor.type === 'system' || actor.type === 'automation' ? 'system' : 'staff',
        created_by_type: actor.type as TransactionEventRow['created_by_type'],
        created_by_id: actor.id,
        granted_refund_id: request.grantedRefundId ?? null,
      },
    ]);
    const requestEvent = appended.results[0]?.event;
    if (!requestEvent) throw new ApiError({ code: 'INTERNAL' });
    const payload = {
      action,
      transaction: {
        id: txnId(row.id),
        psp_reference: row.psp_reference,
        idempotency_key: requestKey(requestEvent),
      },
      ...(request.grantedRefundId
        ? { granted_refund: { id: request.grantedRefundId, reason: request.reason ?? null } }
        : {}),
    };

    let response: ActionResponse | undefined;
    const delays = this.deps.retryDelaysMs;
    for (let attempt = 0; attempt <= delays.length; attempt += 1) {
      try {
        response = await withTimeout(
          this.deps.extensions.transactionActionRequested(
            appGatewayRef(gateway),
            request.action,
            payload,
          ),
          ACTION_TIMEOUT_MS,
        );
        break;
      } catch (error) {
        if (error instanceof ExtensionTimeout || attempt === delays.length) break;
        await sleep(delays[attempt] ?? 0);
      }
    }
    const pending = { transaction: appended.transaction, request: requestEvent, pending: true };
    const result = response?.result ?? null;
    if (response === undefined || response === null || result === null) return pending;
    const type = RESULT_TYPE[request.action][result];
    const amountText = response.amount ?? null;
    if (type === undefined || (amountText !== null && !DECIMAL.test(amountText))) return pending;
    const message = typeof response.message === 'string' ? response.message.slice(0, 1000) : null;
    const { transaction } = await this.ledger.append(context, appended.transaction, [
      {
        type,
        amount: amountText === null ? amount : parseAmount(amountText),
        psp_reference:
          typeof response.psp_reference === 'string' ? response.psp_reference.slice(0, 512) : null,
        related_event_id: requestEvent.id,
        source: 'app_report',
        created_by_type: 'app',
        created_by_id: gateway.app_id,
        message,
        failure_code: type.endsWith('_failure') ? 'other' : null,
      },
    ]);
    return { transaction, request: requestEvent, pending: false };
  }
}
