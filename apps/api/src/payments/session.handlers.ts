import {
  ApiError,
  paymentError,
  type paymentGatewayInitialize,
  type paymentTransactionGetStorefront,
  type paymentTransactionInitialize,
  type paymentTransactionProcess,
  type paymentTransactionsListStorefront,
} from '@commerce/contracts';
import { db, eq, newId, schema, sql } from '@commerce/db';
import { environmentOf, invalid, notFound, writeAudit } from '../attributes/support.js';
import {
  CommittedFailure,
  type OperationContext,
  type OperationHandler,
} from '../gateway/handlers.js';
import { channelCandidates, filterMethods, type Candidate } from './availability.js';
import {
  callConnector,
  ConnectorFailure,
  connectorFailed,
  failureCodeOfError,
  sessionResponseOf,
} from './connectors.js';
import {
  currencyDecimals,
  exponentOf,
  formatAmount,
  parseAmount,
  toMinor,
  toNumeric,
} from './money.js';
import { offlineContextOf, offlineDisplay } from './offline.js';
import { assertNoPan } from './pan-guard.js';
import {
  ExtensionTimeout,
  type PaymentsDependencies,
  type PaymentTarget,
  type SessionResponse,
} from './ports.js';
import {
  actionBlock,
  appGatewayRef,
  applySessionResponse,
  derivedIdempotencyKey,
  extensionFailed,
  GATEWAY_INITIALIZE_TIMEOUT_MS,
  outcomeOf,
  presentStorefront,
  recordExtensionFailure,
  requestKey,
  SESSION_TIMEOUT_MS,
  unresolvedRequest,
  withTimeout,
  type SessionOutcome,
} from './session.js';
import { loadChannelSettings } from './settings.js';
import { findChannel, pgCode, pgcId, txnId, uuidOf, type GatewayRow } from './support.js';
import { amountsOf, type PaymentLedger, type TransactionRow } from './transactions.js';

// F16 §8.7 / §9.2 the storefront payment session (slice F16.3): gateway initialize, transaction
// initialize and process through the payment app's extension points (F04), and the shopper's
// transactions. Manual (offline) gateways (F16.6) show their instructions; connectors (F16.4) call
// the F24 runtime.

type TargetInput = { checkout_id?: string | undefined; order_id?: string | undefined };
type InitializeInput = Parameters<OperationHandler<typeof paymentTransactionInitialize>>[0];

const INITIALIZE_POINT = 'payment.transaction_initialize_session';
const PROCESS_POINT = 'payment.transaction_process_session';

export function sessionHandlers(deps: PaymentsDependencies, ledger: PaymentLedger) {
  /**
   * A connector call of the session (F16.4): the result as a §9.6 session response. A connector
   * error records the failure and answers GATEWAY_ERROR; a timeout leaves the request pending.
   */
  async function connectorSession(
    context: OperationContext,
    gateway: GatewayRow,
    transaction: TransactionRow,
    request: { id: string } & Parameters<typeof recordExtensionFailure>[3],
    method: 'initialize_transaction' | 'process_transaction',
    input: Record<string, unknown>,
    idempotencyKey: string,
  ): Promise<SessionResponse> {
    try {
      const output = await callConnector(deps, gateway, method, input, { idempotencyKey });
      const response = sessionResponseOf(output);
      if (!response)
        throw new ConnectorFailure({
          code: 'PROVIDER_ERROR',
          message: 'The connector answered with an unusable result.',
          retryable: false,
        });
      return response;
    } catch (error) {
      if (!(error instanceof ConnectorFailure)) throw error;
      await recordExtensionFailure(
        ledger,
        context,
        transaction,
        request,
        failureCodeOfError(error.error) as Parameters<typeof recordExtensionFailure>[4],
      );
      throw new CommittedFailure(connectorFailed(error.error, txnId(transaction.id)));
    }
  }

  /** §9.6.2 amounts of a connector request: decimals and minor units of the gateway. */
  async function connectorAmount(amount: bigint, currency: string, gateway: GatewayRow) {
    const decimals = await currencyDecimals(currency);
    return {
      amount: { amount: formatAmount(amount, decimals), currency },
      amount_minor: Number(toMinor(amount, exponentOf(currency, decimals, gateway.capabilities))),
    };
  }

  /** The checkout or order of the call; finding it is the storefront access check (BR-F16-47). */
  async function targetOf(input: TargetInput): Promise<PaymentTarget> {
    if ((input.checkout_id === undefined) === (input.order_id === undefined)) {
      throw invalid('checkout_id', 'exactly_one_of', { fields: ['checkout_id', 'order_id'] });
    }
    if (input.checkout_id !== undefined) {
      const id = uuidOf('chk', input.checkout_id);
      const target = id === undefined ? null : await deps.targets.checkout(id);
      if (!target) throw notFound('checkout_id');
      return target;
    }
    const id = uuidOf('ord', input.order_id as string);
    const target = id === undefined ? null : await deps.targets.order(id);
    if (!target) throw notFound('order_id');
    return target;
  }

  /** BR-F16-13 (active checkout) and BR-F16-14 (order not cancelled, not fully charged). */
  async function assertPayable(target: PaymentTarget): Promise<void> {
    if (target.kind === 'checkout') {
      if (target.status !== 'active') {
        throw paymentError('CHECKOUT_NOT_READY_FOR_PAYMENT', 'checkout_id', {
          problems: [{ code: 'checkout_not_active', status: target.status }],
        });
      }
      return;
    }
    if (target.isCancelled) throw paymentError('ORDER_NOT_PAYABLE', 'order_id');
    const { statuses } = await ledger.summary(target);
    if (statuses.charge_status !== 'none' && statuses.charge_status !== 'partial') {
      throw paymentError('ORDER_NOT_PAYABLE', 'order_id', {
        charge_status: statuses.charge_status,
      });
    }
  }

  /** §8.1 for the target, with attempts left out (they answer PAYMENT_ATTEMPTS_EXCEEDED). */
  async function availableFor(
    context: OperationContext,
    target: PaymentTarget,
  ): Promise<{ candidates: Candidate[]; available: Candidate[] }> {
    const environment = environmentOf(context);
    const channel = await findChannel(target.channelId);
    const settings = await loadChannelSettings(channel.id);
    const candidates = await channelCandidates(channel.id);
    const available = filterMethods(candidates, {
      amount: target.entitled,
      currency: target.currency,
      billingCountry: target.billingCountry,
      shippingCountry: target.shippingCountry,
      defaultCountry: channel.default_country,
      customerId: target.customerId,
      customerGroupIds: target.customerGroupIds,
      deliveryKind: target.deliveryKind,
      target: target.kind,
      orderUnpaid: target.kind === 'checkout' || target.entitled > 0n,
      failedAttempts: new Map(),
      isProduction: environment.kind === 'production',
      allowTestGatewaysInProduction: settings.allow_test_gateways_in_production,
    });
    return { candidates, available };
  }

  /** The chosen method: `payment_method_id`, or `gateway_id` + `method_type`. */
  function chosenMethod(input: InitializeInput, candidates: readonly Candidate[]): Candidate {
    if (input.payment_method_id !== undefined) {
      const id = uuidOf('cpy', input.payment_method_id);
      const found = candidates.find((c) => c.method.id === id);
      if (!found) throw paymentError('PAYMENT_METHOD_NOT_AVAILABLE', 'payment_method_id');
      return found;
    }
    if (input.gateway_id === undefined || input.method_type === undefined) {
      throw new ApiError({ code: 'REQUIRED', field: 'payment_method_id' });
    }
    const gatewayId = uuidOf('pgc', input.gateway_id);
    const found = candidates.find(
      (c) => c.gateway.id === gatewayId && c.method.method_type === input.method_type,
    );
    if (!found) throw paymentError('PAYMENT_METHOD_NOT_AVAILABLE', 'gateway_id');
    return found;
  }

  /** BR-F16-16: an earlier initialize with the same key is replayed when it is the same attempt. */
  async function replayOf(
    environmentId: string,
    key: string,
    target: PaymentTarget,
    candidate: Candidate,
    amount: bigint | null,
  ): Promise<TransactionRow | undefined> {
    const [existing] = await db
      .select()
      .from(schema.paymentTransaction)
      .where(
        sql`${schema.paymentTransaction.environment_id} = ${environmentId}
          and ${schema.paymentTransaction.idempotency_key} = ${key}`,
      )
      .limit(1);
    if (!existing) return undefined;
    const sameTarget =
      target.kind === 'checkout'
        ? existing.checkout_id === target.id
        : existing.order_id === target.id;
    const same =
      sameTarget &&
      existing.channel_payment_method_id === candidate.method.id &&
      (amount === null || parseAmount(existing.requested_amount) === amount);
    if (!same) throw paymentError('DUPLICATE_PAYMENT_ATTEMPT', 'idempotency_key');
    return existing;
  }

  /** BR-F16-15: failed transactions per checkout/order and per method. */
  async function assertAttemptsLeft(target: PaymentTarget, candidate: Candidate): Promise<void> {
    const failed = await ledger.failedAttempts(target);
    const settings = await loadChannelSettings(target.channelId);
    const total = [...failed.values()].reduce((acc, n) => acc + n, 0);
    if (
      total >= settings.max_payment_attempts_per_checkout ||
      (failed.get(candidate.method.id) ?? 0) >= candidate.method.max_attempts_per_checkout
    ) {
      throw paymentError('PAYMENT_ATTEMPTS_EXCEEDED');
    }
  }

  /** BR-F16-12: what is still due once authorized, charged and pending amounts are counted. */
  async function remainingDue(target: PaymentTarget): Promise<bigint> {
    let due = target.entitled;
    if (target.kind === 'checkout') {
      const prepared = await deps.targets.prepareCheckoutForPayment(target.id, null);
      if (prepared.problems.length > 0) {
        throw paymentError('CHECKOUT_NOT_READY_FOR_PAYMENT', 'checkout_id', {
          problems: prepared.problems,
        });
      }
      due = prepared.amountDue;
    }
    const { transactions } = await ledger.summary(target);
    const covered = transactions
      .map(amountsOf)
      .reduce(
        (acc, a) => acc + a.authorized + a.charged + a.authorizePending + a.chargePending,
        0n,
      );
    return due - covered;
  }

  /** §8.6 `effective_flow`. */
  async function flowOf(candidate: Candidate, channelId: string) {
    const settings = await loadChannelSettings(channelId);
    return (
      candidate.method.flow_override ?? candidate.gateway.flow_override ?? settings.default_flow
    );
  }

  async function findOwnTransaction(
    environmentId: string,
    target: PaymentTarget,
    ref: string,
    lock = false,
  ): Promise<TransactionRow> {
    const id = uuidOf('txn', ref);
    const row = id === undefined ? undefined : await ledger.load(id, lock);
    const own =
      row !== undefined &&
      row.environment_id === environmentId &&
      (target.kind === 'checkout' ? row.checkout_id === target.id : row.order_id === target.id);
    if (!own) throw notFound('transaction_id');
    return row;
  }

  return {
    gatewayInitialize: (async (input, context) => {
      environmentOf(context);
      assertNoPan(input);
      const target = await targetOf(input);
      await assertPayable(target);
      const { available } = await availableFor(context, target);
      const amount = input.amount === undefined ? target.entitled : parseAmount(input.amount);
      const items = [];
      for (const requested of input.gateways) {
        const id = uuidOf('pgc', requested.id);
        const gateway = available.find((c) => c.gateway.id === id)?.gateway;
        if (!gateway) {
          items.push({
            gateway_id: requested.id,
            data: null,
            errors: [{ code: 'GATEWAY_NOT_AVAILABLE' }],
          });
          continue;
        }
        if (gateway.kind === 'manual') {
          items.push({ gateway_id: pgcId(gateway.id), data: null, errors: [] });
          continue;
        }
        if (gateway.kind === 'connector') {
          try {
            const output = (await callConnector(deps, gateway, 'initialize_gateway_session', {
              currency: target.currency,
              amount: (await connectorAmount(amount, target.currency, gateway)).amount,
              locale: target.locale ?? null,
            })) as { client_config?: Record<string, unknown> };
            items.push({
              gateway_id: pgcId(gateway.id),
              data: output.client_config ?? null,
              errors: [],
            });
          } catch (error) {
            if (error instanceof ApiError) throw error;
            items.push({
              gateway_id: pgcId(gateway.id),
              data: null,
              errors: [{ code: 'GATEWAY_ERROR' }],
            });
          }
          continue;
        }
        try {
          const answer = await withTimeout(
            deps.extensions.gatewayInitializeSession(appGatewayRef(gateway), {
              gateway: { id: pgcId(gateway.id), app_gateway_id: gateway.app_gateway_id },
              action: await actionBlock('initialize', amount, target.currency, gateway),
              source: target.source ?? null,
              data: requested.data ?? null,
            }),
            GATEWAY_INITIALIZE_TIMEOUT_MS,
          );
          items.push({ gateway_id: pgcId(gateway.id), data: answer.data ?? null, errors: [] });
        } catch (error) {
          if (error instanceof ApiError) throw error;
          items.push({
            gateway_id: pgcId(gateway.id),
            data: null,
            errors: [{ code: 'EXTENSION_FAILED' }],
          });
        }
      }
      return { items };
    }) satisfies OperationHandler<typeof paymentGatewayInitialize>,

    initialize: (async (input, context): Promise<SessionOutcome> => {
      const environment = environmentOf(context);
      assertNoPan(input);
      const target = await targetOf(input);
      const { candidates, available } = await availableFor(context, target);
      const candidate = chosenMethod(input, candidates);
      const gateway = candidate.gateway;
      const requestedAmount = input.amount === undefined ? null : parseAmount(input.amount);
      const exponent = exponentOf(
        target.currency,
        await currencyDecimals(target.currency),
        gateway.capabilities,
      );
      if (requestedAmount !== null) toMinor(requestedAmount, exponent);

      const key =
        input.idempotency_key ??
        derivedIdempotencyKey([
          target.kind,
          target.id,
          gateway.id,
          candidate.method.method_type,
          requestedAmount === null ? '' : toNumeric(requestedAmount),
        ]);
      const replay = await replayOf(environment.id, key, target, candidate, requestedAmount);
      if (replay) return outcomeOf(replay);

      await assertPayable(target);
      await assertAttemptsLeft(target, candidate);
      if (!available.includes(candidate)) {
        throw paymentError(
          'PAYMENT_METHOD_NOT_AVAILABLE',
          input.payment_method_id === undefined ? 'gateway_id' : 'payment_method_id',
        );
      }
      const remaining = await remainingDue(target);
      const amount = requestedAmount ?? remaining;
      if (amount <= 0n || amount > remaining) {
        throw paymentError('AMOUNT_EXCEEDS_DUE', 'amount', {
          remaining_due: toNumeric(remaining > 0n ? remaining : 0n),
        });
      }
      toMinor(amount, exponent);
      if (
        input.store_payment_method &&
        input.store_payment_method !== 'none' &&
        !target.customerId
      ) {
        throw invalid('store_payment_method', 'customer_required');
      }
      // BR-F16-30: offline methods always charge (the money arrives later, outside a PSP).
      const flow = gateway.kind === 'manual' ? 'charge' : await flowOf(candidate, target.channelId);

      const id = newId();
      let row: TransactionRow | undefined;
      try {
        [row] = await db
          .insert(schema.paymentTransaction)
          .values({
            id,
            environment_id: environment.id,
            checkout_id: target.kind === 'checkout' ? target.id : null,
            order_id: target.kind === 'order' ? target.id : null,
            channel_id: target.channelId,
            customer_id: target.customerId,
            gateway_config_id: gateway.id,
            kind: gateway.kind,
            app_id: gateway.app_id,
            channel_payment_method_id: candidate.method.id,
            method_type: candidate.method.method_type,
            name: candidate.method.display_name,
            merchant_reference: txnId(id),
            currency: target.currency,
            flow,
            is_test: gateway.mode === 'test',
            initiated_by: 'customer',
            requested_amount: toNumeric(amount),
            store_payment_method: input.store_payment_method ?? 'none',
            idempotency_key: key,
            return_url: input.return_url ?? null,
            created_by_type: context.principal.actor.type as TransactionRow['created_by_type'],
            created_by_id: context.principal.actor.id,
            updated_by_type: context.principal.actor.type as TransactionRow['updated_by_type'],
            updated_by_id: context.principal.actor.id,
          })
          .returning();
      } catch (error) {
        if (pgCode(error) === '23505')
          throw paymentError('DUPLICATE_PAYMENT_ATTEMPT', 'idempotency_key');
        throw error;
      }
      if (!row) throw new ApiError({ code: 'INTERNAL' });
      await writeAudit(deps.audit, context, {
        operation: 'payment.transaction_initialize',
        action: 'create',
        resource: { type: 'payment_transaction', id: row.id, display: row.name },
        after: row,
      });
      await ledger.created(context, row);
      const appended = await ledger.append(context, row, [
        {
          type: flow === 'authorization' ? 'authorization_request' : 'charge_request',
          amount,
          source: 'storefront_session',
          created_by_type: context.principal.actor.type,
          created_by_id: context.principal.actor.id,
        },
      ]);
      const request = appended.results[0]?.event;
      if (!request) throw new ApiError({ code: 'INTERNAL' });
      const transaction = appended.transaction;

      if (gateway.kind === 'manual') {
        // §8.7 offline branch (F16.6): instructions, reference and due date; nothing is called.
        const display = await offlineDisplay(
          gateway.manual_settings ?? {},
          offlineContextOf(target, deps.now()),
          amount,
          target.currency,
          candidate.method.instructions,
        );
        const { transaction: awaiting } = await ledger.append(
          context,
          transaction,
          [
            {
              type: 'charge_action_required',
              amount,
              related_event_id: request.id,
              source: 'system',
              created_by_type: 'system',
              created_by_id: null,
              action: display.action,
            },
          ],
          display.changes,
        );
        return {
          transaction: await presentStorefront(awaiting),
          event: { type: 'charge_action_required', message: null },
          action: display.action,
          data: display.action.data,
          pending: false,
        };
      }
      // TN-10 deviation (F16 notes): the call runs inside the operation's database transaction.
      if (gateway.kind === 'connector') {
        const money = await connectorAmount(amount, target.currency, gateway);
        let answer: SessionResponse;
        try {
          answer = await connectorSession(
            context,
            gateway,
            transaction,
            request,
            'initialize_transaction',
            {
              transaction_id: txnId(transaction.id),
              merchant_reference: transaction.merchant_reference,
              action: flow === 'authorization' ? 'authorize' : 'charge',
              ...money,
              payment_method_key: candidate.method.method_type,
              payment_data: input.data ?? null,
              customer: { id: target.customerId, email: target.email ?? null },
              order_ref: {
                checkout_id: target.kind === 'checkout' ? target.id : null,
                order_id: target.kind === 'order' ? target.id : null,
              },
              return_urls: { success: transaction.return_url, cancel: transaction.return_url },
              locale: target.locale ?? null,
              idempotency_key: requestKey(request),
            },
            requestKey(request),
          );
        } catch (error) {
          if (error instanceof ExtensionTimeout) return outcomeOf(transaction);
          throw error;
        }
        return applySessionResponse(
          ledger,
          context,
          transaction,
          request,
          gateway,
          'initialize_transaction',
          answer,
        );
      }
      let response;
      try {
        response = await withTimeout(
          deps.extensions.transactionInitializeSession(appGatewayRef(gateway), {
            transaction: {
              id: txnId(transaction.id),
              merchant_reference: transaction.merchant_reference,
              idempotency_key: requestKey(request),
            },
            action: await actionBlock(flow, amount, target.currency, gateway),
            payment_method: { id: candidate.method.id, method_type: candidate.method.method_type },
            store_payment_method: transaction.store_payment_method,
            return_url: transaction.return_url,
            customer_ip_address: context.request.ip,
            source: target.source ?? null,
            data: input.data ?? null,
          }),
          SESSION_TIMEOUT_MS,
        );
      } catch (error) {
        if (error instanceof ExtensionTimeout) return outcomeOf(transaction);
        if (error instanceof ApiError || error instanceof CommittedFailure) throw error;
        await recordExtensionFailure(ledger, context, transaction, request);
        throw new CommittedFailure(extensionFailed(gateway, INITIALIZE_POINT, 'error'));
      }
      return applySessionResponse(
        ledger,
        context,
        transaction,
        request,
        gateway,
        INITIALIZE_POINT,
        response,
      );
    }) satisfies OperationHandler<typeof paymentTransactionInitialize>,

    process: (async (input, context): Promise<SessionOutcome> => {
      const environment = environmentOf(context);
      assertNoPan(input);
      const target = await targetOf(input);
      const transaction = await findOwnTransaction(
        environment.id,
        target,
        input.transaction_id,
        true,
      );
      const request = await unresolvedRequest(transaction);
      if (!request || transaction.kind === 'manual') {
        throw paymentError('TRANSACTION_NOT_PROCESSABLE', 'transaction_id');
      }
      const gateway = await ledger.gatewayOf(transaction);
      const count = await db.execute<{ n: string }>(sql`select count(*)::text as n
        from payment_transaction_event where transaction_id = ${transaction.id}
          and created_at > ${request.created_at}`);
      const attempt = Number(count.rows[0]?.n ?? 0) + 1;
      await writeAudit(deps.audit, context, {
        operation: 'payment.transaction_process',
        action: 'update',
        resource: { type: 'payment_transaction', id: transaction.id, display: transaction.name },
      });
      if (gateway.kind === 'connector') {
        const amount = parseAmount(request.amount ?? transaction.requested_amount);
        let answer: SessionResponse;
        try {
          answer = await connectorSession(
            context,
            gateway,
            transaction,
            request,
            'process_transaction',
            {
              transaction_id: txnId(transaction.id),
              merchant_reference: transaction.merchant_reference,
              psp_reference: transaction.psp_reference,
              action: transaction.flow === 'authorization' ? 'authorize' : 'charge',
              ...(await connectorAmount(amount, transaction.currency, gateway)),
              payment_data: input.data ?? null,
              idempotency_key: `${requestKey(request)}:process:${String(attempt)}`,
            },
            `${requestKey(request)}:process:${String(attempt)}`,
          );
        } catch (error) {
          if (error instanceof ExtensionTimeout) return outcomeOf(transaction);
          throw error;
        }
        return applySessionResponse(
          ledger,
          context,
          transaction,
          request,
          gateway,
          'process_transaction',
          answer,
        );
      }
      let response;
      try {
        response = await withTimeout(
          deps.extensions.transactionProcessSession(appGatewayRef(gateway), {
            transaction: {
              id: txnId(transaction.id),
              merchant_reference: transaction.merchant_reference,
              psp_reference: transaction.psp_reference,
              idempotency_key: `${requestKey(request)}:process:${String(attempt)}`,
            },
            action: await actionBlock(
              transaction.flow,
              parseAmount(request.amount ?? transaction.requested_amount),
              transaction.currency,
              gateway,
            ),
            data: input.data ?? null,
          }),
          SESSION_TIMEOUT_MS,
        );
      } catch (error) {
        if (error instanceof ExtensionTimeout) return outcomeOf(transaction);
        if (error instanceof ApiError || error instanceof CommittedFailure) throw error;
        await recordExtensionFailure(ledger, context, transaction, request);
        throw new CommittedFailure(extensionFailed(gateway, PROCESS_POINT, 'error'));
      }
      return applySessionResponse(
        ledger,
        context,
        transaction,
        request,
        gateway,
        PROCESS_POINT,
        response,
      );
    }) satisfies OperationHandler<typeof paymentTransactionProcess>,

    get: (async (input, context) => {
      const environment = environmentOf(context);
      const target = await targetOf(input);
      return presentStorefront(
        await findOwnTransaction(environment.id, target, input.transaction_id),
      );
    }) satisfies OperationHandler<typeof paymentTransactionGetStorefront>,

    list: (async (input, context) => {
      environmentOf(context);
      const target = await targetOf(input);
      const column =
        target.kind === 'checkout'
          ? schema.paymentTransaction.checkout_id
          : schema.paymentTransaction.order_id;
      const rows = await db
        .select()
        .from(schema.paymentTransaction)
        .where(eq(column, target.id))
        .orderBy(schema.paymentTransaction.created_at, schema.paymentTransaction.id);
      const items = [];
      for (const row of rows) items.push(await presentStorefront(row));
      return { items };
    }) satisfies OperationHandler<typeof paymentTransactionsListStorefront>,
  };
}
