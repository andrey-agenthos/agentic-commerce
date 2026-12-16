// F16 §9.4 staff actions on payment transactions (slice F16.5): capture, void, refund, the
// execution of F18 granted refunds (§8.8), and the handling of requests without a result
// (retry, resolve manually). Offline payments (slice F16.6, §6.4): mark as paid, manual refunds
// and manual transactions. Handlers: apps/api/src/payments/action.handlers.ts and
// offline.handlers.ts.
import { z } from 'zod';
import { MoneyAmount, OFFLINE_METHOD_TYPES } from './payment-config.js';
import { PaymentTransactionSchema } from './payment-transactions.js';
import { registry } from './registry.js';

const Reference = z.string().min(1).max(300);

export const paymentTransactionCharge = registry.define({
  name: 'payment_transaction.charge',
  surface: 'admin',
  kind: 'action',
  title: 'Capture a payment',
  summary:
    'Captures an authorized payment at the provider: `amount` defaults to the authorized amount. Less than authorized needs the gateway capability `partial_capture` (PARTIAL_CAPTURE_NOT_SUPPORTED); more needs `capture_exceeding_authorization` (AMOUNT_EXCEEDS_AUTHORIZED). Without an immediate answer the request stays pending and is polled.',
  input: z.object({
    id: Reference,
    amount: MoneyAmount.optional(),
  }),
  output: PaymentTransactionSchema,
  permissions: ['payments:capture'],
  destructive: true,
});

export const paymentTransactionCancel = registry.define({
  name: 'payment_transaction.cancel',
  surface: 'admin',
  kind: 'action',
  title: 'Void a payment authorization',
  summary:
    'Releases the authorized amount at the provider (void). `amount` below the authorized amount needs the gateway capability `partial_void`.',
  input: z.object({
    id: Reference,
    amount: MoneyAmount.optional(),
  }),
  output: PaymentTransactionSchema,
  permissions: ['payments:capture'],
  destructive: true,
});

export const paymentTransactionRefund = registry.define({
  name: 'payment_transaction.refund',
  surface: 'admin',
  kind: 'action',
  title: 'Refund a payment',
  summary:
    'Refunds a charged payment at the provider, up to the charged amount not yet refunded (AMOUNT_GREATER_THAN_AVAILABLE). Pass the F18 `granted_refund_id` the refund executes.',
  input: z.object({
    id: Reference,
    amount: MoneyAmount.optional(),
    reason: z.string().min(1).max(500).optional(),
    granted_refund_id: Reference.optional(),
  }),
  output: PaymentTransactionSchema,
  permissions: ['payments:refund'],
  destructive: true,
});

export const paymentRefundForGrantedRefund = registry.define({
  name: 'payment.refund_for_granted_refund',
  surface: 'admin',
  kind: 'action',
  title: 'Execute a granted refund',
  summary:
    'Executes an F18 granted refund (`order_refund_id`) on the order’s charged payments, largest available first (§8.8), or on `transaction_id` only. `amount` defaults to what the granted refund still has to execute.',
  input: z.object({
    order_refund_id: Reference,
    transaction_id: Reference.optional(),
    amount: MoneyAmount.optional(),
  }),
  output: z.object({
    executions: z.array(
      z.object({
        transaction_id: z.string(),
        amount: z.string(),
        status: z.enum(['pending', 'success', 'failure']),
      }),
    ),
  }),
  permissions: ['payments:refund'],
  destructive: true,
});

export const paymentTransactionRetryRequest = registry.define({
  name: 'payment_transaction.retry_request',
  surface: 'admin',
  kind: 'action',
  title: 'Retry a pending payment request',
  summary:
    'Sends a charge, refund or cancel request that has no result yet to the provider again, with the same idempotency key (BR-F16-20). Needs the permission of the original action; REQUEST_NOT_PENDING when it already has a result.',
  input: z.object({ id: Reference, event_id: Reference }),
  output: PaymentTransactionSchema,
  permissions: ['payments:read'],
  idempotent: true,
});

export const paymentTransactionResolveManually = registry.define({
  name: 'payment_transaction.resolve_manually',
  surface: 'admin',
  kind: 'action',
  title: 'Record the result of a pending request',
  summary:
    'Records the outcome staff confirmed with the provider for a request without result (`success` or `failure`), with a reason of at least 10 characters and the provider reference.',
  input: z.object({
    id: Reference,
    event_id: Reference,
    result: z.enum(['success', 'failure']),
    amount: MoneyAmount.optional(),
    reason: z.string().min(10).max(500),
    reference: z.string().min(1).max(255).optional(),
  }),
  output: PaymentTransactionSchema,
  permissions: ['payments:write'],
  destructive: true,
});

const PaidAt = z.iso.datetime({ offset: true });

export const paymentTransactionMarkAsPaid = registry.define({
  name: 'payment_transaction.mark_as_paid',
  surface: 'admin',
  kind: 'action',
  title: 'Mark an offline payment as paid',
  summary:
    'Records money that arrived outside a payment provider (bank transfer, cash on delivery, invoice) as a `charge_success` by staff (BR-F16-31). Pass `transaction_id`, or `order_id` to settle the order’s oldest offline payment awaiting money (a manual transaction is created when there is none). `amount` defaults to the outstanding amount; more than that leaves the order overcharged. `reference` is the reference the payer quoted. MARK_AS_PAID_DISABLED when the channel turns it off, PROOF_REQUIRED when the channel requires `proof_asset_id`, ALREADY_PAID when nothing is outstanding.',
  input: z.object({
    transaction_id: Reference.optional(),
    order_id: Reference.optional(),
    amount: MoneyAmount.optional(),
    reference: z.string().min(1).max(255),
    proof_asset_id: Reference.optional(),
    paid_at: PaidAt.optional(),
  }),
  output: PaymentTransactionSchema,
  permissions: ['payments:mark_as_paid'],
  destructive: true,
});

export const paymentTransactionRecordRefund = registry.define({
  name: 'payment_transaction.record_refund',
  surface: 'admin',
  kind: 'action',
  title: 'Record a refund made outside the provider',
  summary:
    'Records money returned to the payer outside a payment provider (cash, bank transfer) as a `refund_success` by staff (§8.8), up to the charged amount not yet refunded (AMOUNT_GREATER_THAN_AVAILABLE). Pass the F18 `granted_refund_id` the refund executes. Nothing is sent to a provider.',
  input: z.object({
    id: Reference,
    amount: MoneyAmount,
    reference: z.string().min(1).max(255),
    proof_asset_id: Reference.optional(),
    granted_refund_id: Reference.optional(),
    reason: z.string().min(1).max(500).optional(),
  }),
  output: PaymentTransactionSchema,
  permissions: ['payments:refund'],
  destructive: true,
});

export const paymentTransactionCreateManual = registry.define({
  name: 'payment_transaction.create_manual',
  surface: 'admin',
  kind: 'action',
  title: 'Record a manual payment',
  summary:
    'Creates a payment recorded by staff for an order or a checkout (exactly one), for money taken outside the platform: `event_type` `charge_success` (paid) or `authorization_success` (reserved). `gateway_id` is a manual gateway; without it the enabled manual gateway of `method_type` is used, then any enabled manual gateway (INVALID `no_manual_gateway` when there is none).',
  input: z.object({
    order_id: Reference.optional(),
    checkout_id: Reference.optional(),
    gateway_id: Reference.optional(),
    method_type: z.enum(OFFLINE_METHOD_TYPES),
    name: z.string().min(1).max(255).optional(),
    amount: MoneyAmount,
    event_type: z.enum(['charge_success', 'authorization_success']).default('charge_success'),
    reference: z.string().min(1).max(255).optional(),
    reason: z.string().min(1).max(500),
    proof_asset_id: Reference.optional(),
    paid_at: PaidAt.optional(),
  }),
  output: PaymentTransactionSchema,
  permissions: ['payments:mark_as_paid'],
  destructive: true,
});
