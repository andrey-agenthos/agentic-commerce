import { z } from 'zod';
import type { AdapterContracts, AdapterContext, MethodContract } from './adapters.js';

// F24 §9.6.2 the payment provider contract (category `payment`, consumer F16): the method set of
// the in-process `PaymentConnector` (F16 §2.3), with output schemas the runtime validates. Slice
// F16.4 / F24.11; the Monri adapter is the first implementation.

const Money = z.object({
  amount: z.string().regex(/^\d{1,15}(\.\d{1,4})?$/),
  currency: z.string().length(3),
});
export type ConnectorMoney = z.infer<typeof Money>;

/** F24 §9.6.2 `TransactionResult.result`. */
export const TRANSACTION_RESULTS = [
  'authorize_success',
  'authorize_failure',
  'authorize_action_required',
  'authorize_pending',
  'charge_success',
  'charge_failure',
  'charge_action_required',
  'charge_pending',
  'refund_success',
  'refund_failure',
  'refund_pending',
  'cancel_success',
  'cancel_failure',
  'cancel_pending',
] as const;
export type TransactionResultValue = (typeof TRANSACTION_RESULTS)[number];

export const TransactionResultSchema = z.object({
  result: z.enum(TRANSACTION_RESULTS),
  /** The PSP reference of this operation (Monri: the order number for payments). */
  psp_reference: z.string().min(1).max(512).nullable().optional(),
  amount: Money.nullable().optional(),
  action: z
    .object({
      type: z.enum(['redirect', 'three_ds', 'sdk', 'qr', 'blik_code', 'voucher']),
      url: z.string().max(2000).optional(),
      data: z.record(z.string(), z.unknown()).optional(),
    })
    .nullable()
    .optional(),
  /** Client-facing data passed to the storefront unchanged (F16 §9.6 `data`). */
  data: z.record(z.string(), z.unknown()).nullable().optional(),
  method_details: z.record(z.string(), z.unknown()).nullable().optional(),
  message: z.string().max(1000).nullable().optional(),
  /** F16 §5.6.2 failure code on failures. */
  failure_code: z.string().max(64).nullable().optional(),
  decline_code: z.string().max(255).nullable().optional(),
  external_url: z.string().max(2000).nullable().optional(),
  raw_status: z.string().max(128).nullable().optional(),
});
export type TransactionResult = z.infer<typeof TransactionResultSchema>;

/**
 * A provider event in ledger terms (F16 §8.11 `NormalizedPspEvent`), from `parse_webhook` and
 * `get_transaction`. `type` is the F16 event type it becomes.
 */
export const NormalizedPaymentEventSchema = z.object({
  /** Dedupe id of the event at the provider (the receipt's `psp_event_id`). */
  id: z.string().min(1).max(255),
  type: z.enum([
    'authorization_success',
    'authorization_failure',
    'charge_success',
    'charge_failure',
    'refund_success',
    'refund_failure',
    'cancel_success',
    'cancel_failure',
    'info',
  ]),
  /** Reference of the operation (matches `TransactionResult.psp_reference`). */
  psp_reference: z.string().min(1).max(512).nullable(),
  /** Our reference sent to the PSP (`txn_…`). */
  merchant_reference: z.string().max(128).nullable(),
  amount: Money.nullable(),
  occurred_at: z.string().max(64).nullable(),
  message: z.string().max(1000).nullable().optional(),
  failure_code: z.string().max(64).nullable().optional(),
  decline_code: z.string().max(255).nullable().optional(),
  method_details: z.record(z.string(), z.unknown()).nullable().optional(),
  raw_type: z.string().max(128).nullable().optional(),
});
export type NormalizedPaymentEvent = z.infer<typeof NormalizedPaymentEventSchema>;

const ParseWebhookOutput = z.object({ events: z.array(NormalizedPaymentEventSchema).max(50) });
const VerifyWebhookOutput = z.object({ valid: z.boolean(), event_id: z.string().optional() });

/** Inputs of the payment methods (F24 §9.6.2), as F16 sends them. */
export type InitializeTransactionInput = {
  transaction_id: string;
  /** Our reference sent to the PSP; one per attempt, never reused (F24 §9.9.1 "Order number"). */
  merchant_reference: string;
  action: 'authorize' | 'charge';
  amount: ConnectorMoney;
  /** The amount in minor units of the currency (F16 §8.16). */
  amount_minor: number;
  payment_method_key: string;
  payment_data?: Record<string, unknown> | null;
  customer?: { id?: string | null; email?: string | null } | null;
  billing_address?: Record<string, unknown> | null;
  shipping_address?: Record<string, unknown> | null;
  order_ref?: { checkout_id?: string | null; order_id?: string | null };
  return_urls?: { success: string | null; cancel: string | null };
  locale?: string | null;
  idempotency_key: string;
};
export type ProcessTransactionInput = {
  transaction_id: string;
  merchant_reference: string;
  psp_reference: string | null;
  action: 'authorize' | 'charge';
  amount: ConnectorMoney;
  amount_minor: number;
  payment_data: Record<string, unknown> | null;
  idempotency_key: string;
};
export type ActionInput = {
  transaction_id: string;
  merchant_reference: string;
  psp_reference: string | null;
  amount: ConnectorMoney;
  amount_minor: number;
  final_capture?: boolean;
  reason?: string | null;
  idempotency_key: string;
};
export type GetTransactionInput = {
  transaction_id: string;
  merchant_reference: string;
  psp_reference: string | null;
};

/**
 * The in-process connector interface of F16 §2.3: what a built-in payment adapter implements.
 * Adapters expose it through `Adapter.call(method, context, input)`; `paymentConnectorAdapter`
 * turns an object of this shape into one.
 */
export interface PaymentConnector {
  test_connection(context: AdapterContext): Promise<unknown>;
  health_check?(context: AdapterContext): Promise<unknown>;
  initialize_gateway_session(
    context: AdapterContext,
    input: { currency: string; amount?: ConnectorMoney | null; locale?: string | null },
  ): Promise<unknown>;
  initialize_transaction(
    context: AdapterContext,
    input: InitializeTransactionInput,
  ): Promise<unknown>;
  process_transaction(context: AdapterContext, input: ProcessTransactionInput): Promise<unknown>;
  capture(context: AdapterContext, input: ActionInput): Promise<unknown>;
  refund(context: AdapterContext, input: ActionInput): Promise<unknown>;
  cancel(context: AdapterContext, input: ActionInput): Promise<unknown>;
  get_transaction(context: AdapterContext, input: GetTransactionInput): Promise<unknown>;
  verify_webhook(
    context: AdapterContext,
    input: { headers: Record<string, string>; raw_body_base64: string },
  ): Promise<unknown>;
  parse_webhook(
    context: AdapterContext,
    input: { headers: Record<string, string>; raw_body_base64: string },
  ): Promise<unknown>;
}

/** Wraps a `PaymentConnector` as a runtime `Adapter` (unknown methods answer UNSUPPORTED). */
export function paymentConnectorAdapter(connector: PaymentConnector) {
  return {
    call(method: string, context: AdapterContext, input: unknown): Promise<unknown> {
      const fn = (connector as unknown as Record<string, unknown>)[method];
      if (typeof fn !== 'function') {
        return Promise.resolve({
          error: { code: 'UNSUPPORTED', message: `No method ${method}.`, retryable: false },
        });
      }
      return (fn as (c: AdapterContext, i: unknown) => Promise<unknown>).call(
        connector,
        context,
        input,
      );
    },
  };
}

/** F24 §9.6.2 timeouts; F16 §8.17 caps the interactive ones at 20 s. */
export const PAYMENT_METHOD_CONTRACTS: Record<string, MethodContract> = {
  list_payment_methods: { timeoutMs: 5_000, effect: 'read', syncPath: true },
  initialize_gateway_session: { timeoutMs: 10_000, effect: 'read', syncPath: true },
  initialize_transaction: {
    timeoutMs: 20_000,
    effect: 'write',
    output: TransactionResultSchema,
    syncPath: true,
  },
  process_transaction: {
    timeoutMs: 20_000,
    effect: 'write',
    output: TransactionResultSchema,
    syncPath: true,
  },
  capture: {
    capability: 'payments.capture',
    timeoutMs: 20_000,
    effect: 'write',
    output: TransactionResultSchema,
  },
  refund: {
    capability: 'payments.refund',
    timeoutMs: 20_000,
    effect: 'write',
    output: TransactionResultSchema,
  },
  cancel: {
    capability: 'payments.cancel',
    timeoutMs: 20_000,
    effect: 'write',
    output: TransactionResultSchema,
  },
  get_transaction: {
    timeoutMs: 10_000,
    effect: 'read',
    output: z.object({
      status: z.string().max(128),
      events: z.array(NormalizedPaymentEventSchema).max(50),
    }),
  },
  list_stored_methods: { capability: 'payments.stored_methods', timeoutMs: 5_000, effect: 'read' },
  delete_stored_method: {
    capability: 'payments.stored_methods',
    timeoutMs: 10_000,
    effect: 'write',
  },
  initialize_tokenization: { capability: 'payments.tokenize', timeoutMs: 20_000, effect: 'write' },
  process_tokenization: { capability: 'payments.tokenize', timeoutMs: 20_000, effect: 'write' },
};

/** Output checks of the common webhook methods for payment adapters. */
export const PAYMENT_WEBHOOK_OUTPUTS = {
  verify_webhook: VerifyWebhookOutput,
  parse_webhook: ParseWebhookOutput,
};

/** Registers the payment category's methods (F24 §9.6.2) on the runtime's contracts. */
export function definePaymentContract(contracts: AdapterContracts): AdapterContracts {
  return contracts.defineCategory('payment', PAYMENT_METHOD_CONTRACTS);
}
