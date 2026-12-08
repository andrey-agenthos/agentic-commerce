// F16 §9.1, §9.4, §9.5 payment transactions (slice F16.2): the transaction representation, the
// admin reads, the app-facing operations (`transaction.*`) and the `payment.transaction.*` events
// (§10.1). Handlers: apps/api/src/payments.
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { listInput, listOutput } from '../list.js';
import { MoneyAmount, PAYMENT_METHOD_TYPES } from './payment-config.js';
import { registry } from './registry.js';

export const TRANSACTION_STATE_VALUES = [
  'initiated',
  'action_required',
  'pending',
  'authorized',
  'partially_charged',
  'charged',
  'partially_refunded',
  'refunded',
  'canceled',
  'failed',
  'expired',
  'chargeback',
] as const;
export const TRANSACTION_ACTION_VALUES = ['charge', 'refund', 'cancel'] as const;
/** §5.6.1. */
export const TRANSACTION_EVENT_TYPE_VALUES = [
  'authorization_request',
  'authorization_action_required',
  'authorization_success',
  'authorization_failure',
  'authorization_adjustment',
  'authorization_expired',
  'charge_request',
  'charge_action_required',
  'charge_success',
  'charge_failure',
  'charge_back',
  'charge_back_reversal',
  'refund_request',
  'refund_success',
  'refund_failure',
  'refund_reverse',
  'cancel_request',
  'cancel_success',
  'cancel_failure',
  'info',
] as const;
/** §5.6.2. */
export const PAYMENT_FAILURE_CODE_VALUES = [
  'declined',
  'insufficient_funds',
  'expired_instrument',
  'invalid_instrument',
  'authentication_required',
  'authentication_failed',
  'fraud_suspected',
  'risk_blocked',
  'limit_exceeded',
  'canceled_by_customer',
  'timeout',
  'extension_failed',
  'invalid_request',
  'not_supported',
  'already_captured',
  'already_refunded',
  'amount_too_large',
  'authorization_expired',
  'processing_error',
  'provider_unavailable',
  'other',
] as const;

const Json = z.record(z.string(), z.unknown());
const Reference = z.string().min(1).max(300);
const HttpsUrl = z.url({ protocol: /^https$/ }).max(2000);

export const TransactionEventSchema = z.object({
  id: z.string(),
  type: z.enum(TRANSACTION_EVENT_TYPE_VALUES),
  amount: z.string().nullable(),
  currency: z.string(),
  psp_reference: z.string().nullable(),
  psp_event_id: z.string().nullable(),
  related_event_id: z.string().nullable(),
  occurred_at: z.iso.datetime(),
  created_at: z.iso.datetime(),
  source: z.string(),
  actor: z.object({ type: z.string(), id: z.string().nullable() }),
  message: z.string().nullable(),
  failure_code: z.string().nullable(),
  failure_detail: z.string().nullable(),
  action: Json.nullable(),
  external_url: z.string().nullable(),
  granted_refund_id: z.string().nullable(),
  info_code: z.string().nullable(),
  is_amount_anomaly: z.boolean(),
});
export type TransactionEvent = z.infer<typeof TransactionEventSchema>;

export const TransactionAmountsSchema = z.object({
  requested: z.string(),
  authorized: z.string(),
  authorize_pending: z.string(),
  charged: z.string(),
  charge_pending: z.string(),
  refunded: z.string(),
  refund_pending: z.string(),
  canceled: z.string(),
  cancel_pending: z.string(),
  chargeback: z.string(),
  captured_total: z.string(),
  psp_fee: z.string().nullable(),
});

/** §9.1 (admin shape). */
export const PaymentTransactionSchema = z.object({
  id: z.string(),
  checkout_id: z.string().nullable(),
  order_id: z.string().nullable(),
  channel_id: z.string(),
  customer_id: z.string().nullable(),
  gateway: z.object({
    id: z.string(),
    name: z.string(),
    kind: z.string(),
    provider_key: z.string(),
    mode: z.string(),
  }),
  payment_method: z
    .object({ id: z.string(), method_type: z.string(), display_name: z.string() })
    .nullable(),
  app_id: z.string().nullable(),
  method_type: z.string(),
  name: z.string(),
  message: z.string().nullable(),
  psp_reference: z.string().nullable(),
  merchant_reference: z.string(),
  payment_reference: z.string().nullable(),
  payment_due_at: z.iso.datetime().nullable(),
  currency: z.string(),
  flow: z.enum(['authorization', 'charge']),
  is_test: z.boolean(),
  initiated_by: z.string(),
  amounts: TransactionAmountsSchema,
  state: z.enum(TRANSACTION_STATE_VALUES),
  available_actions: z.array(z.enum(TRANSACTION_ACTION_VALUES)),
  method_details: Json,
  risk: z
    .object({
      score: z.string().nullable(),
      level: z.string().nullable(),
      provider: z.string().nullable(),
    })
    .nullable(),
  authorization_expires_at: z.iso.datetime().nullable(),
  external_url: z.string().nullable(),
  attention_required: z.boolean(),
  events: z.array(TransactionEventSchema),
  metadata: Json,
  private_metadata: Json,
  version: z.number().int(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});
export type PaymentTransaction = z.infer<typeof PaymentTransactionSchema>;

// ---------------------------------------------------------------------------------------------
// Admin reads (§9.4)

export const paymentTransactionGet = registry.define({
  name: 'payment_transaction.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get a payment transaction',
  summary:
    'One payment transaction with its derived amounts, state, available actions and the full event history (§9.1).',
  input: z.object({ id: Reference }),
  output: PaymentTransactionSchema,
  permissions: ['payments:read'],
});

export const paymentTransactionList = registry.define({
  name: 'payment_transaction.list',
  surface: 'admin',
  kind: 'list',
  title: 'List payment transactions',
  summary:
    'Payment transactions, newest first. Filter by `order_id`, `checkout_id`, `customer_id`, `gateway_id`, `method_type`, `state`, `currency`, `is_test`, `attention_required` and `created_at`; search by PSP or payment reference. Items carry no events (use `payment_transaction.get`).',
  input: listInput(),
  output: listOutput(PaymentTransactionSchema),
  permissions: ['payments:read'],
});

// ---------------------------------------------------------------------------------------------
// App-facing operations (§9.5): the app must own the gateway; other callers need payments:write.

const ReportedEvent = z.object({
  type: z.enum(TRANSACTION_EVENT_TYPE_VALUES),
  amount: MoneyAmount.optional(),
  psp_reference: z.string().min(1).max(512).optional(),
  psp_event_id: z.string().min(1).max(255).optional(),
  related_event_id: Reference.optional(),
  occurred_at: z.iso.datetime({ offset: true }).optional(),
  message: z.string().max(1000).optional(),
  failure_code: z.enum(PAYMENT_FAILURE_CODE_VALUES).optional(),
  failure_detail: z.string().max(255).optional(),
  external_url: HttpsUrl.optional(),
  granted_refund_id: Reference.optional(),
  info_code: z.string().min(1).max(64).optional(),
  fee_amount: MoneyAmount.optional(),
});

const TransactionDetails = {
  name: z.string().min(1).max(255).optional(),
  message: z.string().max(1000).optional(),
  method_details: Json.optional(),
  external_url: HttpsUrl.optional(),
  metadata: Json.optional(),
  private_metadata: Json.optional(),
};

export const transactionCreate = registry.define({
  name: 'transaction.create',
  surface: 'admin',
  kind: 'create',
  title: 'Record a payment transaction (apps)',
  summary:
    'Records a transaction an app processed outside the session API (terminals, external flows) on a checkout or an order, with its initial events. `gateway_id` is the app gateway the transaction belongs to; amounts follow from the events (BR-F16-11).',
  input: z.object({
    checkout_id: Reference.optional(),
    order_id: Reference.optional(),
    gateway_id: Reference,
    method_type: z.enum(PAYMENT_METHOD_TYPES),
    psp_reference: z.string().min(1).max(512).optional(),
    events: z.array(ReportedEvent).max(20).optional(),
    available_actions: z.array(z.enum(TRANSACTION_ACTION_VALUES)).max(3).optional(),
    ...TransactionDetails,
  }),
  output: PaymentTransactionSchema,
  permissions: ['payments:write'],
  mcp: { exclude: true, notes: 'App-facing: apps report what their PSP did.' },
});

export const transactionUpdate = registry.define({
  name: 'transaction.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update a payment transaction (apps)',
  summary:
    'Changes the PSP reference, name, message, method details, external link and metadata of a transaction, and restricts its `available_actions`. Amounts never change here (BR-F16-11).',
  input: z.object({
    id: Reference,
    psp_reference: z.string().min(1).max(512).optional(),
    available_actions: z.array(z.enum(TRANSACTION_ACTION_VALUES)).max(3).nullable().optional(),
    ...TransactionDetails,
  }),
  output: PaymentTransactionSchema,
  permissions: ['payments:write'],
  mcp: { exclude: true, notes: 'App-facing.' },
});

export const transactionEventReport = registry.define({
  name: 'transaction.event_report',
  surface: 'admin',
  kind: 'action',
  title: 'Report a payment event (apps)',
  summary:
    'Reports what happened at the PSP (authorization, charge, refund, cancel results, chargebacks) for a transaction, found by `transaction_id` or by `gateway_id` and the transaction’s `psp_reference`. Idempotent: a duplicate report returns the existing event with `already_processed: true` (BR-F16-22).',
  input: ReportedEvent.extend({
    transaction_id: Reference.optional(),
    gateway_id: Reference.optional(),
    transaction_psp_reference: z.string().min(1).max(512).optional(),
    method_details: Json.optional(),
  }),
  output: z.object({
    event: TransactionEventSchema,
    transaction: PaymentTransactionSchema,
    already_processed: z.boolean(),
  }),
  permissions: ['payments:write'],
  idempotent: true,
  mcp: { exclude: true, notes: 'App-facing.' },
});

export const transactionEventsList = registry.define({
  name: 'transaction.events_list',
  surface: 'admin',
  kind: 'read_action',
  http: { method: 'GET', path: '/transaction/{id}/events' },
  title: 'List the events of a payment transaction (apps)',
  summary: 'The events of a transaction in arrival order.',
  input: z.object({ id: Reference }),
  output: z.object({ items: z.array(TransactionEventSchema) }),
  permissions: ['payments:read'],
  mcp: { exclude: true, notes: 'App-facing; staff use payment_transaction.get.' },
});

// ---------------------------------------------------------------------------------------------
// Events (§10.1): the transaction (admin shape without events and private metadata) plus the
// event that triggered it.

export const PaymentTransactionEventDataSchema = PaymentTransactionSchema.omit({
  events: true,
  private_metadata: true,
}).extend({ event: TransactionEventSchema.nullable() });

const SAMPLE_EVENT = {
  id: 'txv_2KqX7mQ2nWc9RtYb1KzLpE',
  type: 'charge_success' as const,
  amount: '249.99',
  currency: 'PLN',
  psp_reference: 'PSP-8KX2',
  psp_event_id: null,
  related_event_id: null,
  occurred_at: '2026-12-07T10:00:00.000Z',
  created_at: '2026-12-07T10:00:00.000Z',
  source: 'app_report',
  actor: { type: 'app', id: null },
  message: null,
  failure_code: null,
  failure_detail: null,
  action: null,
  external_url: null,
  granted_refund_id: null,
  info_code: null,
  is_amount_anomaly: false,
};
const SAMPLE_TRANSACTION = {
  id: 'txn_2KqX7mQ2nWc9RtYb1KzLpE',
  checkout_id: 'chk_2KqX7mQ2nWc9RtYb1KzLpE',
  order_id: null,
  channel_id: 'chn_2KqX7mQ2nWc9RtYb1KzLpE',
  customer_id: null,
  gateway: {
    id: 'pgc_2KqX7mQ2nWc9RtYb1KzLpE',
    name: 'Card payments',
    kind: 'app',
    provider_key: 'app:psp',
    mode: 'live',
  },
  payment_method: null,
  app_id: null,
  method_type: 'blik',
  name: 'BLIK',
  message: null,
  psp_reference: 'PSP-8KX2',
  merchant_reference: 'txn_2KqX7mQ2nWc9RtYb1KzLpE',
  payment_reference: null,
  payment_due_at: null,
  currency: 'PLN',
  flow: 'charge' as const,
  is_test: false,
  initiated_by: 'customer',
  amounts: {
    requested: '249.99',
    authorized: '0.00',
    authorize_pending: '0.00',
    charged: '249.99',
    charge_pending: '0.00',
    refunded: '0.00',
    refund_pending: '0.00',
    canceled: '0.00',
    cancel_pending: '0.00',
    chargeback: '0.00',
    captured_total: '249.99',
    psp_fee: null,
  },
  state: 'charged' as const,
  available_actions: ['refund' as const],
  method_details: { type: 'blik' },
  risk: null,
  authorization_expires_at: null,
  external_url: null,
  attention_required: false,
  metadata: {},
  version: 2,
  created_at: '2026-12-07T10:00:00.000Z',
  updated_at: '2026-12-07T10:00:00.000Z',
  event: SAMPLE_EVENT,
};

const TRANSACTION_EVENT = {
  emitterModule: 'F16',
  requiredPermission: 'payments:read',
  subjectType: 'payment_transaction',
  channelScoped: true,
  data: PaymentTransactionEventDataSchema,
  sample: SAMPLE_TRANSACTION,
} as const;

/** `payment.transaction.<suffix>` per §10.1. */
const TRANSACTION_EVENTS = {
  created: 'A payment transaction was recorded.',
  updated: 'The amounts, state or details of a payment transaction changed; `changes` lists them.',
  action_required: 'The shopper must act (redirect, 3-D Secure, app push, offline instructions).',
  authorized: 'An authorization succeeded.',
  charged: 'A charge succeeded (PSP capture or a payment marked as paid).',
  failed: 'An authorization or charge failed.',
  refunded: 'A refund succeeded.',
  refund_failed: 'A refund failed.',
  canceled: 'An authorization or awaited offline payment was canceled.',
  chargeback: 'Funds were withdrawn by a chargeback, or returned by its reversal.',
  charge_requested: 'A charge (capture) was requested.',
  refund_requested: 'A refund was requested.',
  cancel_requested: 'A cancel (void) was requested.',
  attention_required: 'A transaction needs attention (amount anomaly, stuck request).',
  authorization_expiring:
    'An authorization with an amount left to capture reaches the warning window before it expires.',
} as const;

export const paymentTransactionEvents = Object.fromEntries(
  Object.entries(TRANSACTION_EVENTS).map(([suffix, description]) => [
    suffix,
    eventRegistry.define({
      type: `payment.transaction.${suffix}`,
      description,
      ...TRANSACTION_EVENT,
    }),
  ]),
);
export type PaymentTransactionEventSuffix = keyof typeof TRANSACTION_EVENTS;
