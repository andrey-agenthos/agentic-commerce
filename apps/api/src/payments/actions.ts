import { ApiError, PAYMENT_FAILURE_CODE_VALUES, paymentError } from '@commerce/contracts';
import type { EventContext } from '../attributes/support.js';
import type { LedgerAction } from './ledger.js';
import {
  actionResponseOf,
  callConnector,
  ConnectorFailure,
  CONNECTOR_ACTION_METHOD,
  reporterOf,
} from './connectors.js';
import { currencyDecimals, exponentOf, formatAmount, parseAmount, toMinor } from './money.js';
import { ExtensionTimeout, type ActionResponse, type PaymentsDependencies } from './ports.js';
import {
  actionBlock,
  ACTION_TIMEOUT_MS,
  appGatewayRef,
  requestKey,
  withTimeout,
} from './session.js';
import { txnId, type GatewayRow } from './support.js';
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

const ACTION_OF: Partial<Record<string, LedgerAction>> = {
  charge_request: 'charge',
  refund_request: 'refund',
  cancel_request: 'cancel',
};

const DECIMAL = /^\d{1,15}(\.\d{1,4})?$/;
const FAILURE_CODES = new Set<string>(PAYMENT_FAILURE_CODE_VALUES);
const failureOf = (code: string | null | undefined): NewEvent['failure_code'] =>
  typeof code === 'string' && FAILURE_CODES.has(code)
    ? (code as NewEvent['failure_code'])
    : 'other';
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
  result: 'success' | 'failure' | null;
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
    if (gateway.kind === 'manual') {
      throw paymentError('ACTION_NOT_AVAILABLE', undefined, { reason: 'manual_gateway' });
    }
    const amount = this.checkAmount(row, gateway.capabilities, request);
    if (amount <= 0n) throw paymentError('AMOUNT_GREATER_THAN_AVAILABLE', 'amount');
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
    return this.send(context, appended.transaction, gateway, requestEvent, request);
  }

  /**
   * F16.5 `retry_request`: sends a request that has no result yet again, with the same
   * idempotency key (BR-F16-20). The caller checked that the request is unresolved.
   */
  async resend(
    context: EventContext,
    row: TransactionRow,
    requestEvent: TransactionEventRow,
  ): Promise<ActionOutcome> {
    const gateway = await this.ledger.gatewayOf(row);
    const action = ACTION_OF[requestEvent.type];
    if (!action || gateway.kind === 'manual') {
      throw paymentError('ACTION_NOT_AVAILABLE', undefined, { reason: 'not_retryable' });
    }
    return this.send(context, row, gateway, requestEvent, {
      action,
      amount: requestEvent.amount === null ? null : parseAmount(requestEvent.amount),
      grantedRefundId: requestEvent.granted_refund_id,
    });
  }

  private async send(
    context: EventContext,
    row: TransactionRow,
    gateway: GatewayRow,
    requestEvent: TransactionEventRow,
    request: ActionRequest,
  ): Promise<ActionOutcome> {
    const amount =
      requestEvent.amount === null ? (request.amount ?? 0n) : parseAmount(requestEvent.amount);
    const action = await actionBlock(request.action, amount, row.currency, gateway);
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

    const decimals = await currencyDecimals(row.currency);
    const connectorInput = {
      transaction_id: txnId(row.id),
      merchant_reference: row.merchant_reference,
      psp_reference: row.psp_reference,
      amount: { amount: formatAmount(amount, decimals), currency: row.currency },
      amount_minor: Number(
        toMinor(amount, exponentOf(row.currency, decimals, gateway.capabilities)),
      ),
      final_capture: true,
      reason: request.reason ?? null,
      idempotency_key: requestKey(requestEvent),
    };
    let response: ActionResponse | undefined;
    const delays = this.deps.retryDelaysMs;
    for (let attempt = 0; attempt <= delays.length; attempt += 1) {
      try {
        if (gateway.kind === 'connector') {
          // §8.17: network errors / 5xx are retried with the same idempotency key.
          response = actionResponseOf(
            await callConnector(
              this.deps,
              gateway,
              CONNECTOR_ACTION_METHOD[request.action],
              connectorInput,
              { idempotencyKey: requestKey(requestEvent) },
            ),
          );
        } else {
          response = await withTimeout(
            this.deps.extensions.transactionActionRequested(
              appGatewayRef(gateway),
              request.action,
              payload,
            ),
            ACTION_TIMEOUT_MS,
          );
        }
        break;
      } catch (error) {
        if (error instanceof ExtensionTimeout || attempt === delays.length) break;
        if (error instanceof ConnectorFailure && !error.error.retryable) break;
        await sleep(delays[attempt] ?? 0);
      }
    }
    const pending = { transaction: row, request: requestEvent, pending: true, result: null };
    const result = response?.result ?? null;
    if (response === undefined || response === null || result === null) return pending;
    const type = RESULT_TYPE[request.action][result];
    const amountText = response.amount ?? null;
    if (type === undefined || (amountText !== null && !DECIMAL.test(amountText))) return pending;
    const message = typeof response.message === 'string' ? response.message.slice(0, 1000) : null;
    const { transaction } = await this.ledger.append(context, row, [
      {
        type,
        amount: amountText === null ? amount : parseAmount(amountText),
        psp_reference:
          typeof response.psp_reference === 'string' ? response.psp_reference.slice(0, 512) : null,
        related_event_id: requestEvent.id,
        ...reporterOf(gateway),
        message,
        failure_code: type.endsWith('_failure') ? failureOf(response.failure_code) : null,
      },
    ]);
    return {
      transaction,
      request: requestEvent,
      pending: false,
      result: type.endsWith('_success') ? 'success' : 'failure',
    };
  }
}
