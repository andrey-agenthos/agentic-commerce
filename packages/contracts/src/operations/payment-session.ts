// F16 §8.7, §9.2 the storefront payment session (slice F16.3): gateway initialize, transaction
// initialize/process through the payment app's extension points, and the shopper's own
// transactions. Handlers: apps/api/src/payments/session.handlers.ts.
import { z } from 'zod';
import { MoneyAmount } from './payment-config.js';
import {
  PaymentTransactionSchema,
  TransactionEventSchema,
  TRANSACTION_EVENT_TYPE_VALUES,
  TransactionAmountsSchema,
} from './payment-transactions.js';
import { registry } from './registry.js';

const Json = z.record(z.string(), z.unknown());
const Reference = z.string().min(1).max(300);
/** Data passed through to the PSP SDK (≤ 32 KB, BR-F16-45 PAN guard). */
const PassThrough = Json.refine((value) => JSON.stringify(value).length <= 32_768, {
  error: 'At most 32 KB.',
});

/** A checkout (F15) or an order (F18) the shopper pays; exactly one. */
const Target = {
  checkout_id: Reference.optional(),
  order_id: Reference.optional(),
};

/** §9.1 storefront shape: no private metadata, risk, PSP links, fees or event actors. */
export const StorefrontTransactionSchema = PaymentTransactionSchema.omit({
  private_metadata: true,
  risk: true,
  external_url: true,
  events: true,
  customer_id: true,
  app_id: true,
}).extend({
  amounts: TransactionAmountsSchema.omit({ psp_fee: true }),
  events: z.array(
    TransactionEventSchema.pick({
      id: true,
      type: true,
      amount: true,
      currency: true,
      occurred_at: true,
      message: true,
      failure_code: true,
    }),
  ),
});
export type StorefrontTransaction = z.infer<typeof StorefrontTransactionSchema>;

/** The result of initialize and process (§9.2). */
export const PaymentSessionResultSchema = z.object({
  transaction: StorefrontTransactionSchema,
  event: z
    .object({ type: z.enum(TRANSACTION_EVENT_TYPE_VALUES), message: z.string().nullable() })
    .nullable(),
  action: Json.nullable(),
  data: Json.nullable(),
  /** No final result yet: poll the checkout or order (§8.7). */
  pending: z.boolean(),
});

const SESSION_ERRORS =
  'CHECKOUT_NOT_READY_FOR_PAYMENT, AMOUNT_EXCEEDS_DUE, AMOUNT_PRECISION_INVALID, PAYMENT_METHOD_NOT_AVAILABLE, PAYMENT_ATTEMPTS_EXCEEDED, DUPLICATE_PAYMENT_ATTEMPT, PAN_NOT_ALLOWED, EXTENSION_FAILED, GATEWAY_ERROR';

export const paymentGatewayInitialize = registry.define({
  name: 'payment.gateway_initialize',
  surface: 'storefront',
  kind: 'action',
  http: { method: 'POST', path: '/payment/gateway-initialize' },
  title: 'Initialize payment gateways for a checkout or order',
  summary:
    'Asks each gateway for its client configuration (hosted fields, wallet buttons) before the shopper pays. Per-gateway failures come back in `errors`; nothing is stored.',
  input: z.object({
    ...Target,
    gateways: z
      .array(z.object({ id: Reference, data: PassThrough.optional() }))
      .min(1)
      .max(10),
    amount: MoneyAmount.optional(),
  }),
  output: z.object({
    items: z.array(
      z.object({
        gateway_id: z.string(),
        data: Json.nullable(),
        errors: z.array(z.object({ code: z.string() })),
      }),
    ),
  }),
  permissions: [],
  externalEffects: true,
  mcp: { exclude: true },
});

export const paymentTransactionInitialize = registry.define({
  name: 'payment.transaction_initialize',
  surface: 'storefront',
  kind: 'action',
  http: { method: 'POST', path: '/payment/transaction-initialize' },
  title: 'Start a payment',
  summary: `Starts paying a checkout or order with a payment method (\`payment_method_id\`, or \`gateway_id\` + \`method_type\`). The amount defaults to what is still due. Idempotent per \`idempotency_key\`. Errors: ${SESSION_ERRORS}.`,
  input: z.object({
    ...Target,
    payment_method_id: Reference.optional(),
    gateway_id: Reference.optional(),
    method_type: z.string().min(1).max(64).optional(),
    amount: MoneyAmount.optional(),
    store_payment_method: z.enum(['none', 'on_session', 'off_session']).optional(),
    data: PassThrough.optional(),
    return_url: z
      .url({ protocol: /^https$/ })
      .max(2000)
      .optional(),
    idempotency_key: z.string().min(1).max(255).optional(),
  }),
  output: PaymentSessionResultSchema,
  permissions: [],
  externalEffects: true,
  moneyMoving: true,
  mcp: { exclude: true },
});

export const paymentTransactionProcess = registry.define({
  name: 'payment.transaction_process',
  surface: 'storefront',
  kind: 'action',
  http: { method: 'POST', path: '/payment/transaction-process' },
  title: 'Continue a payment',
  summary:
    'Continues a payment after the shopper acted (redirect return, 3-D Secure, wallet or bank app confirmation). The transaction must belong to the given checkout or order and have a request without a result (TRANSACTION_NOT_PROCESSABLE).',
  input: z.object({ ...Target, transaction_id: Reference, data: PassThrough.optional() }),
  output: PaymentSessionResultSchema,
  permissions: [],
  externalEffects: true,
  moneyMoving: true,
  mcp: { exclude: true },
});

export const paymentTransactionGetStorefront = registry.define({
  name: 'payment.transaction_get',
  surface: 'storefront',
  kind: 'read_action',
  http: { method: 'GET', path: '/payment/transactions/{transaction_id}' },
  title: 'Get a payment of a checkout or order',
  summary: 'One transaction of the given checkout or order (storefront shape).',
  input: z.object({ ...Target, transaction_id: Reference }),
  output: StorefrontTransactionSchema,
  permissions: [],
  mcp: { exclude: true },
});

export const paymentTransactionsListStorefront = registry.define({
  name: 'payment.transactions_list',
  surface: 'storefront',
  kind: 'read_action',
  http: { method: 'GET', path: '/payment/transactions' },
  title: 'List the payments of a checkout or order',
  summary: 'The transactions of a checkout or order, oldest first (storefront shape).',
  input: z.object(Target),
  output: z.object({ items: z.array(StorefrontTransactionSchema) }),
  permissions: [],
  mcp: { exclude: true },
});
