import { createHash } from 'node:crypto';
import {
  ApiError,
  PAYMENT_FAILURE_CODE_VALUES,
  paymentError,
  type StorefrontTransaction,
} from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import type { EventContext } from '../attributes/support.js';
import { CommittedFailure } from '../gateway/handlers.js';
import { currencyDecimals, exponentOf, formatAmount, parseAmount, toMinor } from './money.js';
import { reporterOf } from './connectors.js';
import { ExtensionTimeout, type AppGatewayRef, type SessionResponse } from './ports.js';
import { appId, txnId, txvId, type GatewayRow } from './support.js';
import {
  presentTransaction,
  type NewEvent,
  type PaymentLedger,
  type TransactionEventRow,
  type TransactionRow,
} from './transactions.js';

// F16 §8.7 the parts of the session flow shared by initialize and process (slice F16.3): calling a
// payment app's extension point with its timeout, mapping the §9.6 response onto the ledger, and
// the storefront shape of a transaction.

/** §8.17 interactive calls toward payment apps. */
export const SESSION_TIMEOUT_MS = 20_000;
export const GATEWAY_INITIALIZE_TIMEOUT_MS = 10_000;
export const ACTION_TIMEOUT_MS = 20_000;

/** §8.7 `apply_response`: the ledger event of each session result; requests stay pending. */
const RESULT_EVENT: Record<string, NewEvent['type'] | null> = {
  AUTHORIZATION_SUCCESS: 'authorization_success',
  AUTHORIZATION_FAILURE: 'authorization_failure',
  AUTHORIZATION_ACTION_REQUIRED: 'authorization_action_required',
  AUTHORIZATION_REQUEST: null,
  CHARGE_SUCCESS: 'charge_success',
  CHARGE_FAILURE: 'charge_failure',
  CHARGE_ACTION_REQUIRED: 'charge_action_required',
  CHARGE_REQUEST: null,
};

const FAILURE_CODES = new Set<string>(PAYMENT_FAILURE_CODE_VALUES);
const DECIMAL = /^\d{1,15}(\.\d{1,4})?$/;

export type SessionOutcome = {
  transaction: StorefrontTransaction;
  event: { type: TransactionEventRow['type']; message: string | null } | null;
  action: Record<string, unknown> | null;
  data: Record<string, unknown> | null;
  pending: boolean;
};

/** Runs an extension call with its §8.17 timeout; a late answer is `ExtensionTimeout`. */
export async function withTimeout<T>(call: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      call,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new ExtensionTimeout());
        }, ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export function appGatewayRef(gateway: GatewayRow): AppGatewayRef {
  if (gateway.kind !== 'app' || !gateway.app_id || !gateway.app_gateway_id) {
    throw new ApiError({ code: 'INTERNAL' });
  }
  return { id: gateway.id, appId: gateway.app_id, appGatewayId: gateway.app_gateway_id };
}

/** F04 `EXTENSION_FAILED` with its details (F04 §error codes). */
export function extensionFailed(
  gateway: GatewayRow,
  extensionPoint: string,
  reason: 'timeout' | 'error' | 'invalid_response',
): ApiError {
  return new ApiError({
    code: 'EXTENSION_FAILED',
    details: {
      extension_point: extensionPoint,
      app_id: gateway.app_id ? appId(gateway.app_id) : null,
      reason,
    },
  });
}

/** §9.1 storefront shape: no private metadata, risk, PSP links, fees or event actors. */
export async function presentStorefront(row: TransactionRow): Promise<StorefrontTransaction> {
  const full = await presentTransaction(row, true);
  /* eslint-disable @typescript-eslint/no-unused-vars -- left out of the storefront shape */
  const {
    private_metadata: _p,
    risk: _r,
    external_url: _x,
    customer_id: _c,
    app_id: _a,
    events,
    amounts: { psp_fee: _f, ...amounts },
    ...rest
  } = full;
  /* eslint-enable @typescript-eslint/no-unused-vars -- end of the storefront omissions */
  return {
    ...rest,
    amounts,
    events: events.map((event) => ({
      id: event.id,
      type: event.type,
      amount: event.amount,
      currency: event.currency,
      occurred_at: event.occurred_at,
      message: event.message,
      failure_code: event.failure_code,
    })),
  };
}

/** The session result of a stored transaction (a replayed initialize, a pending process). */
export async function outcomeOf(
  row: TransactionRow,
  extra: { action?: Record<string, unknown> | null; data?: Record<string, unknown> | null } = {},
): Promise<SessionOutcome> {
  const events = await db
    .select()
    .from(schema.paymentTransactionEvent)
    .where(
      sql`${schema.paymentTransactionEvent.transaction_id} = ${row.id}
        and ${schema.paymentTransactionEvent.type} not in ('authorization_request', 'charge_request', 'info')`,
    )
    .orderBy(schema.paymentTransactionEvent.created_at, schema.paymentTransactionEvent.id);
  const last = events.at(-1);
  const action =
    extra.action !== undefined
      ? extra.action
      : row.state === 'action_required'
        ? (last?.action ?? null)
        : null;
  return {
    transaction: await presentStorefront(row),
    event: last ? { type: last.type, message: last.message } : null,
    action,
    data: extra.data ?? null,
    pending: row.state === 'initiated' || row.state === 'pending',
  };
}

/** The request event of a transaction that has no result yet (`transaction_process`). */
export async function unresolvedRequest(
  row: TransactionRow,
): Promise<TransactionEventRow | undefined> {
  if (
    parseAmount(row.authorize_pending_amount) === 0n &&
    parseAmount(row.charge_pending_amount) === 0n
  ) {
    return undefined;
  }
  const type = row.flow === 'authorization' ? 'authorization_request' : 'charge_request';
  const [request] = await db
    .select()
    .from(schema.paymentTransactionEvent)
    .where(
      sql`${schema.paymentTransactionEvent.transaction_id} = ${row.id}
        and ${schema.paymentTransactionEvent.type} = ${type}`,
    )
    .orderBy(sql`${schema.paymentTransactionEvent.created_at} desc`)
    .limit(1);
  return request;
}

/** §9.6 `action` block: the amount in decimals and in minor units of the gateway. */
export async function actionBlock(
  type: string,
  amount: bigint,
  currency: string,
  gateway: GatewayRow,
): Promise<Record<string, unknown>> {
  const decimals = await currencyDecimals(currency);
  const exponent = exponentOf(currency, decimals, gateway.capabilities);
  const minor = toMinor(amount, exponent);
  return {
    type,
    amount: formatAmount(amount, decimals),
    currency,
    amount_minor: Number(minor),
  };
}

/** `derived:` + sha256 of the attempt in a 10-minute window (BR-F16-16, key not sent). */
export function derivedIdempotencyKey(parts: readonly string[], now = Date.now()): string {
  const bucket = Math.floor(now / 600_000);
  const hash = createHash('sha256')
    .update([...parts, String(bucket)].join('\u001f'))
    .digest('hex');
  return `derived:${hash}`;
}

/**
 * Maps a §9.6 session response onto the ledger (`apply_response`). Invalid responses are
 * extension failures; a `*_FAILURE` result commits and answers GATEWAY_ERROR.
 */
export async function applySessionResponse(
  ledger: PaymentLedger,
  context: EventContext,
  transaction: TransactionRow,
  request: TransactionEventRow,
  gateway: GatewayRow,
  extensionPoint: string,
  response: SessionResponse | null | undefined,
): Promise<SessionOutcome> {
  const result = response?.result;
  if (!response || typeof result !== 'string' || !(result in RESULT_EVENT)) {
    await recordExtensionFailure(ledger, context, transaction, request);
    throw new CommittedFailure(extensionFailed(gateway, extensionPoint, 'invalid_response'));
  }
  const type = RESULT_EVENT[result] ?? null;
  const amountText = response.amount ?? null;
  if (amountText !== null && !DECIMAL.test(amountText)) {
    await recordExtensionFailure(ledger, context, transaction, request);
    throw new CommittedFailure(extensionFailed(gateway, extensionPoint, 'invalid_response'));
  }
  const amount =
    amountText !== null
      ? parseAmount(amountText)
      : request.amount === null
        ? null
        : parseAmount(request.amount);
  const pspReference =
    typeof response.psp_reference === 'string' ? response.psp_reference.slice(0, 512) : null;
  const message = typeof response.message === 'string' ? response.message.slice(0, 1000) : null;
  const failureCode =
    typeof response.failure_code === 'string' && FAILURE_CODES.has(response.failure_code)
      ? (response.failure_code as NewEvent['failure_code'])
      : type?.endsWith('_failure')
        ? 'other'
        : null;
  const action = response.action && typeof response.action === 'object' ? response.action : null;
  const externalUrl =
    typeof response.external_url === 'string' && /^https:\/\//.test(response.external_url)
      ? response.external_url.slice(0, 2000)
      : null;

  const changes: Partial<typeof schema.paymentTransaction.$inferInsert> = {};
  if (pspReference !== null && transaction.psp_reference === null) {
    const taken = await db.execute(sql`select 1 from payment_transaction
      where gateway_config_id = ${transaction.gateway_config_id} and psp_reference = ${pspReference}
        and id <> ${transaction.id} limit 1`);
    if (taken.rows.length === 0) changes.psp_reference = pspReference;
  }
  if (response.payment_method_details && typeof response.payment_method_details === 'object') {
    changes.method_details = response.payment_method_details;
  }
  if (externalUrl !== null) changes.external_url = externalUrl;
  if (message !== null) changes.message = message;

  const events: NewEvent[] =
    type === null
      ? []
      : [
          {
            type,
            amount,
            psp_reference: pspReference,
            related_event_id: request.id,
            ...reporterOf(gateway),
            message,
            failure_code: failureCode,
            action,
            external_url: externalUrl,
          },
        ];
  const { transaction: updated } = await ledger.append(context, transaction, events, changes);
  if (type?.endsWith('_failure')) {
    throw new CommittedFailure(
      paymentError('GATEWAY_ERROR', undefined, {
        failure_code: failureCode,
        message,
        transaction_id: txnId(updated.id),
      }),
    );
  }
  return {
    transaction: await presentStorefront(updated),
    event: type === null ? null : { type, message },
    action,
    data: response.data && typeof response.data === 'object' ? response.data : null,
    pending: type === null,
  };
}

/** §8.7 "on extension failure (app): append failure (extension_failed)". */
export async function recordExtensionFailure(
  ledger: PaymentLedger,
  context: EventContext,
  transaction: TransactionRow,
  request: TransactionEventRow,
  failureCode: NewEvent['failure_code'] = 'extension_failed',
): Promise<TransactionRow> {
  const type =
    request.type === 'authorization_request' ? 'authorization_failure' : 'charge_failure';
  const { transaction: updated } = await ledger.append(context, transaction, [
    {
      type,
      amount: request.amount === null ? null : parseAmount(request.amount),
      related_event_id: request.id,
      source: 'system',
      created_by_type: 'system',
      created_by_id: null,
      failure_code: failureCode,
    },
  ]);
  return updated;
}

/** The outgoing idempotency key of a request event (BR-F16-20). */
export const requestKey = (request: Pick<TransactionEventRow, 'id'>) => txvId(request.id);
