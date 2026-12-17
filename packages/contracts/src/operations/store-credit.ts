// F13 store credit (§5.17, §5.18, §6.5, §7.6, §8.15, §9.5, §9.7, slice F13.14): accounts and their
// lot ledger, staff credits and adjustments with the approval threshold, freeze / unfreeze / close,
// gift card conversion and the liability report on the Admin API; the shopper's balance and
// history on the Storefront API; events (§10.1). Handlers: apps/api/src/discounts/store-credit*.ts.
// Debit at order creation, reversal on cancellation, refund credits and tender application are
// service calls of F15/F18 (`store-credit.ts`), not operations.
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { listInput, listOutput } from '../list.js';
import { registry } from './registry.js';

export const STORE_CREDIT_ACCOUNT_STATUSES = ['active', 'frozen', 'closed'] as const;
export const STORE_CREDIT_TRANSACTION_TYPES = [
  'credit',
  'debit',
  'expiry',
  'reversal',
  'adjustment',
] as const;
export const STORE_CREDIT_TRANSACTION_SOURCES = [
  'refund',
  'return_resolution',
  'goodwill',
  'loyalty_conversion',
  'gift_card_conversion',
  'promotion',
  'order_payment',
  'order_cancellation',
  'refund_of_spend',
  'expiry',
  'manual_adjustment',
  'migration',
] as const;
/** Sources a staff member or app may give `store_credit.credit` (§9.5); the rest have their own paths. */
export const STORE_CREDIT_CREDIT_SOURCES = [
  'goodwill',
  'promotion',
  'migration',
  'loyalty_conversion',
  'gift_card_conversion',
] as const;

const Id = z.string().min(1).max(300);
const Money = z.string().regex(/^\d{1,15}(\.\d{1,4})?$/);
const SignedMoney = z.string().regex(/^-?\d{1,15}(\.\d{1,4})?$/);
const Currency = z.string().regex(/^[A-Z]{3}$/);
const ReasonCode = z.string().trim().min(1).max(64);
const Reason = z.string().trim().min(1).max(500);
const Note = z.string().trim().max(1000);
const CustomerNote = z.string().trim().max(200);
const Nullable = <T extends z.ZodType>(schema: T) => schema.nullable().optional();
const ActorSchema = z.object({ type: z.string(), id: z.string().nullable() });

export const StoreCreditAccountSchema = z.object({
  /** `sca_…` */
  id: z.string(),
  customer_id: z.string(),
  currency: z.string(),
  balance: z.string(),
  status: z.enum(STORE_CREDIT_ACCOUNT_STATUSES),
  lifetime_credited: z.string(),
  lifetime_debited: z.string(),
  /** The earliest expiry of an open lot. */
  next_expiry_at: z.iso.datetime().nullable(),
  last_activity_at: z.iso.datetime().nullable(),
  version: z.number().int(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});
export type StoreCreditAccount = z.infer<typeof StoreCreditAccountSchema>;

/** A credit lot that still has money (§8.15, consumed FIFO by expiry, BR-F13-44). */
export const StoreCreditLotSchema = z.object({
  /** The `sct_…` transaction that opened the lot. */
  transaction_id: z.string(),
  type: z.enum(STORE_CREDIT_TRANSACTION_TYPES),
  source: z.enum(STORE_CREDIT_TRANSACTION_SOURCES),
  amount: z.string(),
  remaining: z.string(),
  expires_at: z.iso.datetime().nullable(),
  occurred_at: z.iso.datetime(),
});

export const StoreCreditAccountDetailSchema = StoreCreditAccountSchema.extend({
  open_lots: z.array(StoreCreditLotSchema),
});

/** §5.18: one ledger entry (`sct_…`), immutable but for the remaining amount of a lot. */
export const StoreCreditTransactionSchema = z.object({
  id: z.string(),
  account_id: z.string(),
  customer_id: z.string(),
  type: z.enum(STORE_CREDIT_TRANSACTION_TYPES),
  source: z.enum(STORE_CREDIT_TRANSACTION_SOURCES),
  /** Signed: credits and positive adjustments > 0, debits, expiry and negative adjustments < 0. */
  amount: z.string(),
  currency: z.string(),
  balance_after: z.string(),
  /** Set when the entry opened a lot. */
  lot_expires_at: z.iso.datetime().nullable(),
  lot_remaining: z.string().nullable(),
  /** Debits, expiry and negative adjustments: the lots they consumed; reversals: the lots restored. */
  lot_allocations: z.array(z.object({ credit_transaction_id: z.string(), amount: z.string() })),
  reverses_transaction_id: z.string().nullable(),
  order_id: z.string().nullable(),
  checkout_id: z.string().nullable(),
  order_refund_id: z.string().nullable(),
  order_return_id: z.string().nullable(),
  gift_card_id: z.string().nullable(),
  reason_code: z.string().nullable(),
  note: z.string().nullable(),
  customer_visible_note: z.string().nullable(),
  actor: ActorSchema.nullable(),
  occurred_at: z.iso.datetime(),
});
export type StoreCreditTransaction = z.infer<typeof StoreCreditTransactionSchema>;

// ---------------------------------------------------------------------------------------------
// Admin operations (§9.5)

export const storeCreditAccountList = registry.define({
  name: 'store_credit_account.list',
  surface: 'admin',
  kind: 'list',
  title: 'List store credit accounts',
  summary:
    'Store credit accounts (one per customer and currency), newest first. Filter by customer_id, currency, status, balance and next_expiry_at. Sort by created_at, balance, next_expiry_at or last_activity_at.',
  input: listInput(),
  output: listOutput(StoreCreditAccountSchema),
  permissions: ['store_credit:read'],
});

export const storeCreditAccountGet = registry.define({
  name: 'store_credit_account.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get a store credit account',
  summary:
    'One store credit account by id (`sca_…`) or `cus_…:<currency>` (the customer and currency), with its open lots.',
  input: z.object({ id: Id }),
  output: StoreCreditAccountDetailSchema,
  permissions: ['store_credit:read'],
});

export const storeCreditTransactionList = registry.define({
  name: 'store_credit_transaction.list',
  surface: 'admin',
  kind: 'list',
  title: 'List store credit transactions',
  summary:
    'The store credit ledger, newest first. Filter by account_id, customer_id, type, source, order_id and occurred_at.',
  input: listInput(),
  output: listOutput(StoreCreditTransactionSchema),
  permissions: ['store_credit:read'],
});

export const storeCreditCredit = registry.define({
  name: 'store_credit.credit',
  surface: 'admin',
  kind: 'action',
  title: 'Add store credit',
  summary:
    "Credits `amount` to the customer's account in `currency` (created on first credit; the currency must be used by a channel, INVALID otherwise). `reason_code` comes from the store's reason codes and is required for goodwill. Without `expires_at` the store default expiry applies; `null` means no expiry. Above the approval threshold of the currency the caller also needs store_credit:approve (PERMISSION_DENIED). `idempotency_key` makes a retry return the same transaction. Emits `store_credit.credited`.",
  input: z.object({
    customer_id: Id,
    currency: Currency,
    amount: Money,
    source: z.enum(STORE_CREDIT_CREDIT_SOURCES).default('goodwill'),
    reason_code: Nullable(ReasonCode),
    note: Nullable(Note),
    customer_visible_note: Nullable(CustomerNote),
    expires_at: Nullable(z.iso.datetime()),
    notify_customer: z.boolean().default(false),
    idempotency_key: Nullable(z.string().min(1).max(200)),
  }),
  output: StoreCreditTransactionSchema,
  permissions: ['store_credit:write'],
  moneyMoving: true,
});

export const storeCreditAccountAdjust = registry.define({
  name: 'store_credit_account.adjust',
  surface: 'admin',
  kind: 'action',
  title: 'Adjust store credit',
  summary:
    'Changes the balance by a signed `amount` with a `reason_code` from the store list. A positive amount opens a lot without expiry; a negative one consumes lots by expiry and fails with STORE_CREDIT_NEGATIVE_BALANCE below zero. Above the approval threshold the caller also needs store_credit:approve. Emits `store_credit.adjusted`.',
  input: z.object({
    id: Id,
    amount: SignedMoney,
    reason_code: ReasonCode,
    note: Nullable(Note),
    customer_visible_note: Nullable(CustomerNote),
    expected_version: z.number().int().min(1).optional(),
  }),
  output: StoreCreditTransactionSchema,
  permissions: ['store_credit:write'],
  supportsExpectedVersion: true,
  moneyMoving: true,
});

const statusChange = (verb: 'freeze' | 'unfreeze' | 'close', title: string, summary: string) =>
  registry.define({
    name: `store_credit_account.${verb}`,
    surface: 'admin',
    kind: 'action',
    title,
    summary,
    input: z.object({ id: Id, reason: Reason }),
    output: StoreCreditAccountSchema,
    permissions: ['store_credit:write'],
  });

export const storeCreditAccountFreeze = statusChange(
  'freeze',
  'Freeze store credit',
  'Freezes an active account: its credit cannot be spent until unfrozen (STATE_TRANSITION otherwise). `reason` is required. Emits `store_credit.account_updated`.',
);
export const storeCreditAccountUnfreeze = statusChange(
  'unfreeze',
  'Unfreeze store credit',
  'Makes a frozen account active again (STATE_TRANSITION otherwise). Emits `store_credit.account_updated`.',
);
export const storeCreditAccountClose = statusChange(
  'close',
  'Close a store credit account',
  'Closes an active or frozen account with a zero balance (STORE_CREDIT_NONZERO_BALANCE otherwise); closed is final. Emits `store_credit.account_updated`.',
);

export const storeCreditConvertGiftCard = registry.define({
  name: 'store_credit.convert_gift_card',
  surface: 'admin',
  kind: 'action',
  title: 'Convert a gift card to store credit',
  summary:
    "Moves the whole balance of an active gift card to the customer's store credit in the card's currency: the card gets a `balance_adjusted` ledger entry to zero and the account a `gift_card_conversion` credit. Emits `gift_card.balance_changed` and `store_credit.credited`.",
  input: z.object({ gift_card_id: Id, customer_id: Id }),
  output: z.object({
    transaction: StoreCreditTransactionSchema,
    gift_card: z.object({ id: z.string(), current_balance: z.string() }),
  }),
  permissions: ['store_credit:write', 'gift_cards:adjust_balance'],
  moneyMoving: true,
});

export const StoreCreditLiabilityRowSchema = z.object({
  currency: z.string(),
  /** Accounts with a positive balance at `as_of`. */
  accounts_count: z.number().int(),
  credited: z.string(),
  spent: z.string(),
  expired: z.string(),
  /** Σ ledger amounts up to `as_of`. */
  outstanding: z.string(),
});

export const storeCreditLiabilityReport = registry.define({
  name: 'store_credit.liability_report',
  surface: 'admin',
  kind: 'read_action',
  title: 'Store credit liability',
  summary:
    'Outstanding store credit per currency at `as_of` (default now), reconstructed from the ledger: credited (credits, reversals and positive adjustments), spent (debits and negative adjustments), expired and outstanding.',
  input: z.object({ as_of: z.iso.datetime().optional(), currency: Currency.optional() }),
  output: z.object({
    as_of: z.iso.datetime(),
    rows: z.array(StoreCreditLiabilityRowSchema),
  }),
  permissions: ['store_credit:read', 'analytics:read'],
});

// ---------------------------------------------------------------------------------------------
// Storefront (§9.7)

export const storefrontCustomerStoreCredit = registry.define({
  name: 'customer.store_credit',
  surface: 'storefront',
  kind: 'read_action',
  title: 'Get my store credit',
  summary:
    "The signed-in shopper's store credit (X-Customer-Token) per currency with the next expiring amount, and the 50 newest transactions with the note meant for the customer.",
  input: z.object({}),
  output: z.object({
    accounts: z.array(
      z.object({
        currency: z.string(),
        balance: z.string(),
        status: z.enum(['active', 'frozen']),
        next_expiry: z.object({ amount: z.string(), at: z.iso.datetime() }).nullable(),
      }),
    ),
    transactions: z.array(
      z.object({
        id: z.string(),
        currency: z.string(),
        type: z.enum(STORE_CREDIT_TRANSACTION_TYPES),
        source: z.enum(STORE_CREDIT_TRANSACTION_SOURCES),
        amount: z.string(),
        balance_after: z.string(),
        expires_at: z.iso.datetime().nullable(),
        note: z.string().nullable(),
        order_id: z.string().nullable(),
        occurred_at: z.iso.datetime(),
      }),
    ),
  }),
  permissions: [],
  http: { method: 'GET', path: '/customer/store-credit' },
});

// ---------------------------------------------------------------------------------------------
// Events (§10.1)

export const StoreCreditMovementSchema = z.object({
  account_id: z.string(),
  customer_id: z.string(),
  transaction_id: z.string(),
  currency: z.string(),
  type: z.enum(STORE_CREDIT_TRANSACTION_TYPES),
  /** Signed, as in the ledger. */
  amount: z.string(),
  balance_after: z.string(),
  source: z.enum(STORE_CREDIT_TRANSACTION_SOURCES),
  reason_code: z.string().nullable(),
  customer_visible_note: z.string().nullable(),
  order_id: z.string().nullable(),
  /** `store_credit.credit` with `notify_customer` (F19 template `store_credit_added`). */
  notify_customer: z.boolean(),
});

const SAMPLE_MOVEMENT = {
  account_id: 'sca_2KqX7mQ2nWc9RtYb1KzLpE',
  customer_id: 'cus_2KqX7mQ2nWc9RtYb1KzLpE',
  transaction_id: 'sct_2KqX7mQ2nWc9RtYb1KzLpE',
  currency: 'BAM',
  type: 'credit' as const,
  amount: '20.0000',
  balance_after: '50.0000',
  source: 'goodwill' as const,
  reason_code: 'late_delivery',
  customer_visible_note: 'Sorry for the delay',
  order_id: null,
  notify_customer: true,
};

const movement = (type: string, description: string) =>
  eventRegistry.define({
    type,
    emitterModule: 'F13',
    subjectType: 'store_credit_account',
    description,
    data: StoreCreditMovementSchema,
    sample: SAMPLE_MOVEMENT,
    requiredPermission: 'store_credit:read',
  });

export const storeCreditCredited = movement(
  'store_credit.credited',
  'Store credit was added: a staff or app credit, a refund, a gift card conversion or the reversal of an order payment.',
);
export const storeCreditDebited = movement(
  'store_credit.debited',
  'Store credit paid part of an order (debit at order creation).',
);
export const storeCreditAdjusted = movement(
  'store_credit.adjusted',
  'Staff adjusted a store credit balance up or down.',
);
export const storeCreditExpired = movement(
  'store_credit.expired',
  'A store credit lot expired; `amount` is the forfeited (negative) remainder.',
);
export const storeCreditAccountUpdated = eventRegistry.define({
  type: 'store_credit.account_updated',
  emitterModule: 'F13',
  subjectType: 'store_credit_account',
  description: 'A store credit account was frozen, unfrozen or closed.',
  data: StoreCreditAccountSchema.extend({ reason: z.string().nullable() }),
  sample: {
    id: 'sca_2KqX7mQ2nWc9RtYb1KzLpE',
    customer_id: 'cus_2KqX7mQ2nWc9RtYb1KzLpE',
    currency: 'BAM',
    balance: '50.0000',
    status: 'frozen' as const,
    lifetime_credited: '80.0000',
    lifetime_debited: '30.0000',
    next_expiry_at: null,
    last_activity_at: '2026-12-01T10:00:00.000Z',
    version: 3,
    created_at: '2026-11-20T10:00:00.000Z',
    updated_at: '2026-12-01T10:00:00.000Z',
    reason: 'fraud review',
  },
  requiredPermission: 'store_credit:read',
});
