// F13 gift cards (§5.14 – §5.16, §6.4, §7.4, §8.11, §9.4, §9.7, slice F13.12): issuing, editing,
// activation, balance adjustments, the ledger, code reveal and PIN reset on the Admin API, and the
// shopper's balance check on the Storefront API, with their events (§10.1). Handlers:
// apps/api/src/discounts/gift-card*.ts. Debit, credit and tender application are service calls of
// F15/F18 (`gift-cards.ts`), not operations.
//
// The plaintext code is returned once, by `gift_card.create` (BR-F13-34); afterwards only
// `code_last4` unless the caller holds gift_cards:reveal_code.
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { listInput, listOutput } from '../list.js';
import { registry } from './registry.js';

export const GIFT_CARD_STATUSES = ['pending', 'active', 'deactivated', 'expired'] as const;
export const GIFT_CARD_SOURCES = [
  'purchase',
  'manual',
  'bulk',
  'automation',
  'refund',
  'return_resolution',
  'loyalty',
  'import',
  'api',
  'replacement',
] as const;
export const GIFT_CARD_DELIVERY_STATUSES = [
  'not_required',
  'pending',
  'scheduled',
  'sent',
  'failed',
  'bounced',
] as const;
export const GIFT_CARD_EVENT_TYPES = [
  'issued',
  'bought',
  'activated',
  'deactivated',
  'balance_adjusted',
  'used_in_order',
  'refunded_in_order',
  'reversed',
  'expiry_updated',
  'expired',
  'tags_updated',
  'sent_to_customer',
  'resent',
  'delivery_failed',
  'note_added',
  'assigned_to_customer',
  'unassigned_from_customer',
  'code_revealed',
  'updated',
] as const;
/** Sources a staff member or app may give `gift_card.create` (purchase and bulk have their own paths). */
export const GIFT_CARD_CREATE_SOURCES = [
  'manual',
  'api',
  'automation',
  'loyalty',
  'replacement',
] as const;
export const MAX_GIFT_CARD_TAGS = 20;
export const MAX_GIFT_CARD_BULK = 100;
/** Default cap of an initial or adjusted balance when `gift_card_max_balance` has none for the currency. */
export const DEFAULT_GIFT_CARD_MAX_BALANCE = '100000';

const Json = z.record(z.string(), z.unknown());
const Nullable = <T extends z.ZodType>(schema: T) => schema.nullable().optional();
/** `gc_…` or `ext:<external_reference>`. */
const Reference = z.string().min(1).max(300);
const Id = z.string().min(1).max(300);
const Money = z.string().regex(/^\d{1,15}(\.\d{1,4})?$/);
const SignedMoney = z.string().regex(/^-?\d{1,15}(\.\d{1,4})?$/);
const Currency = z.string().regex(/^[A-Z]{3}$/);
const Tag = z.string().trim().min(1).max(50);
/** A gift card code as typed: letters, digits, spaces and dashes (normalized per §8.11.1). */
const CodeText = z.string().trim().min(1).max(100);
const Reason = z.string().trim().min(1).max(500);

const ActorSchema = z.object({ type: z.string(), id: z.string().nullable() });

export const GiftCardSchema = z.object({
  id: z.string(),
  /** `•••• •••• •••• K7QX`: the code is never shown again after creation (BR-F13-34). */
  masked_code: z.string(),
  code_last4: z.string(),
  code_prefix: z.string().nullable(),
  currency: z.string(),
  initial_balance: z.string(),
  current_balance: z.string(),
  status: z.enum(GIFT_CARD_STATUSES),
  is_promotional: z.boolean(),
  expires_at: z.iso.datetime().nullable(),
  source: z.enum(GIFT_CARD_SOURCES),
  source_order_id: z.string().nullable(),
  bought_in_channel_id: z.string().nullable(),
  /** Empty: every channel whose currency is the card's. */
  usable_channel_ids: z.array(z.string()),
  issued_to_customer_id: z.string().nullable(),
  issued_to_email: z.string().nullable(),
  recipient_name: z.string().nullable(),
  recipient_email: z.string().nullable(),
  sender_name: z.string().nullable(),
  personal_message: z.string().nullable(),
  send_at: z.iso.datetime().nullable(),
  delivery_status: z.enum(GIFT_CARD_DELIVERY_STATUSES),
  has_pin: z.boolean(),
  batch_id: z.string().nullable(),
  activated_at: z.iso.datetime().nullable(),
  deactivated_at: z.iso.datetime().nullable(),
  deactivation_reason: z.string().nullable(),
  last_used_at: z.iso.datetime().nullable(),
  /** PIN brute-force lock (5 failed PINs → 1 h). */
  locked_until: z.iso.datetime().nullable(),
  external_reference: z.string().nullable(),
  tags: z.array(z.string()),
  metadata: Json,
  private_metadata: Json,
  version: z.number().int(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});
export type GiftCard = z.infer<typeof GiftCardSchema>;

/** §5.15: one entry of the timeline and balance ledger (`gce_…`). */
export const GiftCardEventSchema = z.object({
  id: z.string(),
  gift_card_id: z.string(),
  type: z.enum(GIFT_CARD_EVENT_TYPES),
  /** Signed; set for balance-affecting types only. */
  balance_delta: z.string().nullable(),
  balance_after: z.string().nullable(),
  currency: z.string(),
  order_id: z.string().nullable(),
  checkout_id: z.string().nullable(),
  order_refund_id: z.string().nullable(),
  actor: ActorSchema.nullable(),
  reason: z.string().nullable(),
  note: z.string().nullable(),
  data: Json,
  occurred_at: z.iso.datetime(),
});
export type GiftCardEvent = z.infer<typeof GiftCardEventSchema>;

export const GiftCardDetailSchema = GiftCardSchema.extend({
  /** The 20 newest ledger entries; `gift_card.events` pages through all of them. */
  recent_events: z.array(GiftCardEventSchema),
});

/** `gift_card.create`: the card with its plaintext code (shown this once) and the generated PIN. */
export const GiftCardCreatedSchema = GiftCardSchema.extend({
  code: z.string(),
  pin: z.string().nullable(),
});

const CardFields = {
  expires_at: Nullable(z.iso.datetime()),
  issued_to_customer_id: Nullable(Id),
  issued_to_email: Nullable(z.email().max(320)),
  recipient_name: Nullable(z.string().trim().max(120)),
  recipient_email: Nullable(z.email().max(320)),
  sender_name: Nullable(z.string().trim().max(120)),
  personal_message: Nullable(z.string().max(500)),
  usable_channel_ids: z.array(Id).max(100).optional(),
  tags: z.array(Tag).max(MAX_GIFT_CARD_TAGS).optional(),
  metadata: Json.optional(),
  private_metadata: Json.optional(),
};

// ---------------------------------------------------------------------------------------------
// Admin operations (§9.4)

export const giftCardList = registry.define({
  name: 'gift_card.list',
  surface: 'admin',
  kind: 'list',
  title: 'List gift cards',
  summary:
    'Gift cards with masked codes, newest first. Filter by status, currency, source, is_promotional, current_balance, issued_to_customer_id, code_last4, expires_at, created_at, last_used_at, batch_id and tag (eq, in); `search` matches the last four characters of the code, the issued-to and recipient emails and the external reference. Sort by created_at, current_balance, expires_at or last_used_at.',
  input: listInput(),
  output: listOutput(GiftCardSchema),
  permissions: ['gift_cards:read'],
});

export const giftCardGet = registry.define({
  name: 'gift_card.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get a gift card',
  summary:
    'One gift card by id or `ext:<external_reference>` with its 20 newest ledger entries. The code is masked; use gift_card.reveal_code to see it.',
  input: z.object({ id: Reference }),
  output: GiftCardDetailSchema,
  permissions: ['gift_cards:read'],
});

export const giftCardFindByCode = registry.define({
  name: 'gift_card.find_by_code',
  surface: 'admin',
  kind: 'read_action',
  title: 'Find a gift card by code',
  summary:
    'The gift card of a full code (spaces, dashes, the store prefix and look-alike letters are tolerated, §8.11.1). NOT_FOUND otherwise. Limited to 60 lookups per minute per staff member or key (GIFT_CARD_RATE_LIMITED).',
  input: z.object({ code: CodeText }),
  output: GiftCardDetailSchema,
  permissions: ['gift_cards:read'],
  mcp: { notes: 'The code travels in the request body, never in a URL.' },
});

export const giftCardCreate = registry.define({
  name: 'gift_card.create',
  surface: 'admin',
  kind: 'create',
  title: 'Issue a gift card',
  summary:
    'Issues an active gift card with `initial_balance` in `currency` (at most `gift_card_max_balance` of the currency, default 100 000). The code is generated (80 bits, Crockford base32, the store prefix) unless a custom `code` of at least 10 characters is given (UNIQUE when taken). The response carries the plaintext `code` and the generated `pin` (with `require_pin`) exactly once. Without `expires_at` the store default applies (§8.11.4); a purchased-card minimum term gives GIFT_CARD_EXPIRY_TOO_SHORT. With `recipient_email` the code is emailed (F19 notification `gift_card.delivery`): now (`send_now`, default) or at `send_at` (at most 365 days ahead). Emits `gift_card.issued`.',
  input: z.object({
    currency: Currency,
    initial_balance: Money,
    code: Nullable(CodeText),
    is_promotional: z.boolean().default(false),
    source: z.enum(GIFT_CARD_CREATE_SOURCES).default('manual'),
    require_pin: z.boolean().optional(),
    send_at: Nullable(z.iso.datetime()),
    /**
     * With a recipient and no future `send_at`: email the code now (F19 `gift_card.delivery`).
     * False leaves the card undelivered (`delivery_status: not_required`) until `gift_card.resend`.
     */
    send_now: z.boolean().default(true),
    note: Nullable(z.string().max(2000)),
    external_reference: Nullable(z.string().max(255)),
    ...CardFields,
  }),
  output: GiftCardCreatedSchema,
  permissions: ['gift_cards:write'],
});

export const MAX_GIFT_CARD_BULK_SYNC = 500;

export const giftCardBulkCreate = registry.define({
  name: 'gift_card.bulk_create',
  surface: 'admin',
  kind: 'action',
  title: 'Issue gift cards in bulk',
  summary:
    'Issues `count` cards (at most 500 in one request) of `balance` in `currency`, source `bulk`, without PIN, active or deactivated. They share a batch (`discount_code_batch`, target `gift_card`, `batch_id` in the list filter). The response carries the batch and a CSV of the plaintext codes (`code,balance,currency,expires_at`) exactly once; later the codes are only revealed one by one. Emits `gift_card.issued` per card.',
  input: z.object({
    count: z.number().int().min(1).max(MAX_GIFT_CARD_BULK_SYNC),
    currency: Currency,
    balance: Money,
    expires_at: Nullable(z.iso.datetime()),
    is_promotional: z.boolean().default(false),
    status: z.enum(['active', 'deactivated']).default('active'),
    tags: z.array(Tag).max(MAX_GIFT_CARD_TAGS).optional(),
    usable_channel_ids: z.array(Id).max(100).optional(),
  }),
  output: z.object({
    batch_id: z.string(),
    created_count: z.number().int(),
    file_name: z.string(),
    content: z.string(),
  }),
  permissions: ['gift_cards:write', 'gift_cards:export'],
  http: { method: 'POST', path: '/gift-card/bulk-create' },
});

export const giftCardUpdate = registry.define({
  name: 'gift_card.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update a gift card',
  summary:
    'Changes the expiry, assignment, recipient, usable channels, tags or metadata. A new expiry writes an `expiry_updated` ledger entry and is checked against the minimum term (GIFT_CARD_EXPIRY_TOO_SHORT). `expected_version` guards against concurrent edits. Emits `gift_card.updated`.',
  input: z.object({ id: Reference, ...CardFields }),
  output: GiftCardSchema,
  permissions: ['gift_cards:write'],
  supportsExpectedVersion: true,
});

export const giftCardActivate = registry.define({
  name: 'gift_card.activate',
  surface: 'admin',
  kind: 'action',
  title: 'Activate a gift card',
  summary:
    'Activates a pending or deactivated gift card that has not expired (STATE_TRANSITION otherwise). Emits `gift_card.activated`.',
  input: z.object({ id: Reference, reason: Nullable(Reason) }),
  output: GiftCardSchema,
  permissions: ['gift_cards:write'],
});

export const giftCardDeactivate = registry.define({
  name: 'gift_card.deactivate',
  surface: 'admin',
  kind: 'action',
  title: 'Deactivate a gift card',
  summary:
    'Deactivates a pending or active gift card; it can no longer pay. `reason` is required. Emits `gift_card.deactivated`.',
  input: z.object({ id: Reference, reason: Reason }),
  output: GiftCardSchema,
  permissions: ['gift_cards:write'],
});

const BulkResults = z.object({
  results: z.array(
    z.object({
      id: z.string(),
      ok: z.boolean(),
      error: z.object({ code: z.string() }).optional(),
    }),
  ),
});

export const giftCardBulkActivate = registry.define({
  name: 'gift_card.bulk_activate',
  surface: 'admin',
  kind: 'action',
  title: 'Activate gift cards in bulk',
  summary: 'Activates up to 100 gift cards; each result carries its own error.',
  input: z.object({
    ids: z.array(Reference).min(1).max(MAX_GIFT_CARD_BULK),
    reason: Nullable(Reason),
  }),
  output: BulkResults,
  permissions: ['gift_cards:write'],
  bulk: true,
});

export const giftCardBulkDeactivate = registry.define({
  name: 'gift_card.bulk_deactivate',
  surface: 'admin',
  kind: 'action',
  title: 'Deactivate gift cards in bulk',
  summary: 'Deactivates up to 100 gift cards with one reason; each result carries its own error.',
  input: z.object({ ids: z.array(Reference).min(1).max(MAX_GIFT_CARD_BULK), reason: Reason }),
  output: BulkResults,
  permissions: ['gift_cards:write'],
  bulk: true,
});

export const giftCardAdjustBalance = registry.define({
  name: 'gift_card.adjust_balance',
  surface: 'admin',
  kind: 'action',
  title: 'Adjust a gift card balance',
  summary:
    'Changes the balance by a signed `delta` or to `new_balance` (exactly one), with a required `reason`; writes a `balance_adjusted` ledger entry. The balance never goes below zero or above the currency cap (INVALID). Emits `gift_card.balance_changed`.',
  input: z
    .object({
      id: Reference,
      delta: SignedMoney.optional(),
      new_balance: Money.optional(),
      reason: Reason,
      expected_version: z.number().int().min(1).optional(),
    })
    .refine((value) => (value.delta === undefined) !== (value.new_balance === undefined), {
      path: ['delta'],
      error: 'exactly one of delta or new_balance is required',
    }),
  output: GiftCardSchema,
  permissions: ['gift_cards:adjust_balance'],
  supportsExpectedVersion: true,
  moneyMoving: true,
});

export const giftCardRevealCode = registry.define({
  name: 'gift_card.reveal_code',
  surface: 'admin',
  kind: 'action',
  title: 'Reveal a gift card code',
  summary:
    'Returns the full code. Writes a `code_revealed` ledger entry and an audit entry with the reason (BR-F13-34).',
  input: z.object({ id: Reference, reason: Reason }),
  output: z.object({ code: z.string() }),
  permissions: ['gift_cards:reveal_code'],
  mcp: {
    exclude: true,
    notes: 'Not an MCP tool: revealing secrets needs the environment setting of F04 (§9.8).',
  },
});

export const giftCardResetPin = registry.define({
  name: 'gift_card.reset_pin',
  surface: 'admin',
  kind: 'action',
  title: 'Reset a gift card PIN',
  summary:
    'Generates a new 4-digit PIN (returned once), clears failed attempts and the lock. Emits `gift_card.updated`.',
  input: z.object({ id: Reference }),
  output: z.object({ pin: z.string() }),
  permissions: ['gift_cards:write'],
});

export const giftCardAddNote = registry.define({
  name: 'gift_card.add_note',
  surface: 'admin',
  kind: 'action',
  title: 'Add a note to a gift card',
  summary: 'Adds a `note_added` entry to the timeline.',
  input: z.object({ id: Reference, note: z.string().trim().min(1).max(2000) }),
  output: GiftCardEventSchema,
  permissions: ['gift_cards:write'],
});

export const giftCardEvents = registry.define({
  name: 'gift_card.events',
  surface: 'admin',
  kind: 'list',
  title: 'List the ledger of a gift card',
  summary:
    'Timeline and balance ledger of a gift card, newest first. Filter by type, order_id and occurred_at.',
  input: listInput({ gift_card_id: Reference }),
  output: listOutput(GiftCardEventSchema),
  permissions: ['gift_cards:read'],
  http: { method: 'GET', path: '/gift-card/{gift_card_id}/events' },
});

export const giftCardDelete = registry.define({
  name: 'gift_card.delete',
  surface: 'admin',
  kind: 'delete',
  title: 'Delete a gift card',
  summary:
    'Deletes a gift card that was never used and whose balance never changed; otherwise DEPENDENCY (deactivate it instead).',
  input: z.object({ id: Reference }),
  output: z.object({ deleted: z.literal(true) }),
  permissions: ['gift_cards:delete'],
  destructive: true,
});

export const giftCardBulkDelete = registry.define({
  name: 'gift_card.bulk_delete',
  surface: 'admin',
  kind: 'action',
  title: 'Delete gift cards in bulk',
  summary: 'Deletes up to 100 unused gift cards; each result carries its own error.',
  input: z.object({ ids: z.array(Reference).min(1).max(MAX_GIFT_CARD_BULK) }),
  output: BulkResults,
  permissions: ['gift_cards:delete'],
  bulk: true,
  destructive: true,
});

export const giftCardTagList = registry.define({
  name: 'gift_card_tag.list',
  surface: 'admin',
  kind: 'read_action',
  title: 'List gift card tags',
  summary:
    'The tags used on gift cards with how many cards carry each; `search` matches the start.',
  input: z.object({ search: z.string().max(50).optional() }),
  output: z.object({ items: z.array(z.object({ name: z.string(), count: z.number().int() })) }),
  permissions: ['gift_cards:read'],
  http: { method: 'GET', path: '/gift-card-tag' },
});

export const giftCardCurrencies = registry.define({
  name: 'gift_card.currencies',
  surface: 'admin',
  kind: 'read_action',
  title: 'List gift card currencies',
  summary: 'The currencies gift cards exist in.',
  input: z.object({}),
  output: z.object({ items: z.array(z.string()) }),
  permissions: ['gift_cards:read'],
  http: { method: 'GET', path: '/gift-card-currencies' },
});

export const GiftCardLiabilityRowSchema = z.object({
  currency: z.string(),
  is_promotional: z.boolean(),
  source: z.enum(GIFT_CARD_SOURCES),
  /** `YYYY-MM` of issuance (UTC). */
  issue_month: z.string(),
  cards_count: z.number().int(),
  /** Σ `issued` / `bought` entries. */
  issued_amount: z.string(),
  /** Σ spent in orders less what orders refunded to the cards. */
  redeemed_amount: z.string(),
  /** Balance forfeited at expiry less what an expiry extension gave back (breakage realized). */
  expired_amount: z.string(),
  /** Σ every ledger entry up to `as_of`. */
  outstanding_amount: z.string(),
  /** Outstanding on cards without any ledger entry in the 24 months before `as_of`. */
  estimated_breakage: z.string(),
});
export type GiftCardLiabilityRow = z.infer<typeof GiftCardLiabilityRowSchema>;

export const giftCardLiabilityReport = registry.define({
  name: 'gift_card.liability_report',
  surface: 'admin',
  kind: 'read_action',
  title: 'Gift card liability',
  summary:
    'Gift card liability at `as_of` (default now) reconstructed from the ledger (§8.11.7), one row per currency, promotional flag, source and issue month: cards, issued, redeemed, expired (breakage realized), outstanding and estimated breakage (outstanding of cards idle for 24 months). JSON only; CSV/XLSX export comes with F23.',
  input: z.object({
    as_of: z.iso.datetime().optional(),
    currency: Currency.optional(),
    is_promotional: z
      .union([z.boolean(), z.enum(['true', 'false']).transform((value) => value === 'true')])
      .optional(),
    source: z.enum(GIFT_CARD_SOURCES).optional(),
  }),
  output: z.object({
    as_of: z.iso.datetime(),
    rows: z.array(GiftCardLiabilityRowSchema),
  }),
  permissions: ['gift_cards:read', 'analytics:read'],
  http: { method: 'GET', path: '/gift-card-liability' },
});

export const giftCardResend = registry.define({
  name: 'gift_card.resend',
  surface: 'admin',
  kind: 'action',
  title: 'Send a gift card again',
  summary:
    'Emails the code of an active gift card now (F19 notification `gift_card.delivery`): to `email` when given (it becomes the recipient), else to the recipient, else to the issued-to email. `channel_id` picks the sales channel of the notification settings and its locale (default: the channel it was bought in). `outcome`: `queued` (the message id is kept on the card), `not_configured` (the notification is off or has no template; the delivery job tries again later), `retry` or `failed`. STATE_TRANSITION when the card is not active; INVALID `no_recipient` without any email.',
  input: z.object({
    id: Reference,
    email: Nullable(z.email().max(320)),
    channel_id: Nullable(Id),
  }),
  output: z.object({
    queued: z.boolean(),
    outcome: z.enum(['queued', 'not_configured', 'retry', 'failed']),
    gift_card: GiftCardSchema,
  }),
  permissions: ['gift_cards:write'],
});

/** Rows one `gift_card.export` returns in its response (the F23 export job takes over above). */
export const MAX_GIFT_CARD_EXPORT_ROWS = 10_000;

export const giftCardExport = registry.define({
  name: 'gift_card.export',
  surface: 'admin',
  kind: 'read_action',
  title: 'Export gift cards',
  summary:
    'Exports gift cards as CSV: the `gift_card.list` filter and search, or up to 100 `ids`. Columns: id, code (masked; the full code with `include_codes`, which needs gift_cards:reveal_code and writes a `code_revealed` entry per card), currency, initial and current balance, status, promotional flag, expiry, source, order, issued-to and recipient email, delivery status, batch, tags, last used, created. At most 10 000 rows (INVALID `too_many_rows`); until the F23 export jobs exist the file is returned in the response.',
  input: z.object({
    filter: z.union([Json, z.string().max(8192)]).optional(),
    search: z.string().min(1).max(200).optional(),
    ids: z.array(Reference).min(1).max(MAX_GIFT_CARD_BULK).optional(),
    include_codes: z.boolean().default(false),
    format: z.enum(['csv']).default('csv'),
  }),
  output: z.object({
    format: z.literal('csv'),
    file_name: z.string(),
    row_count: z.number().int(),
    content: z.string(),
  }),
  permissions: ['gift_cards:export'],
  http: { method: 'POST', path: '/gift-card/export' },
  mcp: { notes: 'include_codes is refused through MCP (codes are secrets, BR-F13-34).' },
});

// ---------------------------------------------------------------------------------------------
// Storefront (§9.7)

export const storefrontGiftCardCheckBalance = registry.define({
  name: 'gift_card.check_balance',
  surface: 'storefront',
  kind: 'read_action',
  title: 'Check a gift card balance',
  summary:
    'The balance and expiry of a gift card code (and its PIN when it has one). Every failure is GIFT_CARD_INVALID, whatever the cause; after 20 failed checks from one IP in an hour (the store setting) GIFT_CARD_RATE_LIMITED for an hour. Answers take at least 150 ms. `status` is `inactive` for deactivated, pending and expired cards.',
  input: z.object({ code: CodeText, pin: z.string().max(12).optional() }),
  output: z.object({
    balance: z.object({ amount: z.string(), currency: z.string() }),
    expires_at: z.iso.datetime().nullable(),
    status: z.enum(['active', 'inactive']),
  }),
  permissions: [],
  mcp: { exclude: true },
});

// ---------------------------------------------------------------------------------------------
// Events (§10.1)

/** A gift card as events carry it: never the code (it reaches the recipient only by the F19 email). */
export const GiftCardEventDataSchema = GiftCardSchema.omit({ private_metadata: true });

const SAMPLE_GIFT_CARD = {
  id: 'gc_2KqX7mQ2nWc9RtYb1KzLpE',
  masked_code: '•••• •••• •••• K7QX',
  code_last4: 'K7QX',
  code_prefix: 'GC',
  currency: 'BAM',
  initial_balance: '100.0000',
  current_balance: '100.0000',
  status: 'active' as const,
  is_promotional: false,
  expires_at: null,
  source: 'manual' as const,
  source_order_id: null,
  bought_in_channel_id: null,
  usable_channel_ids: [],
  issued_to_customer_id: null,
  issued_to_email: 'jan@example.ba',
  recipient_name: null,
  recipient_email: null,
  sender_name: null,
  personal_message: null,
  send_at: null,
  delivery_status: 'not_required' as const,
  has_pin: false,
  batch_id: null,
  activated_at: '2026-11-20T10:00:00.000Z',
  deactivated_at: null,
  deactivation_reason: null,
  last_used_at: null,
  locked_until: null,
  external_reference: null,
  tags: [],
  metadata: {},
  version: 1,
  created_at: '2026-11-20T10:00:00.000Z',
  updated_at: '2026-11-20T10:00:00.000Z',
};

const giftCardEvent = (type: string, description: string) =>
  eventRegistry.define({
    type,
    emitterModule: 'F13',
    subjectType: 'gift_card',
    description,
    data: GiftCardEventDataSchema,
    sample: SAMPLE_GIFT_CARD,
    requiredPermission: 'gift_cards:read',
    containsPii: true,
  });

export const giftCardIssued = giftCardEvent(
  'gift_card.issued',
  'A gift card was issued (any source). The code is not in the payload.',
);
export const giftCardActivated = giftCardEvent('gift_card.activated', 'A gift card was activated.');
export const giftCardDeactivated = giftCardEvent(
  'gift_card.deactivated',
  'A gift card was deactivated.',
);
export const giftCardUpdated = giftCardEvent(
  'gift_card.updated',
  'A gift card changed (expiry, assignment, recipient, channels, tags, metadata or PIN); `changes` lists the fields.',
);
export const giftCardDeleted = eventRegistry.define({
  type: 'gift_card.deleted',
  emitterModule: 'F13',
  subjectType: 'gift_card',
  description: 'An unused gift card was deleted.',
  data: z.object({ id: z.string(), code_last4: z.string(), currency: z.string() }),
  sample: { id: 'gc_2KqX7mQ2nWc9RtYb1KzLpE', code_last4: 'K7QX', currency: 'BAM' },
  requiredPermission: 'gift_cards:read',
});
export const giftCardUsed = eventRegistry.define({
  type: 'gift_card.used',
  emitterModule: 'F13',
  subjectType: 'gift_card',
  description: 'A gift card paid part of an order (debit at order creation).',
  data: z.object({
    gift_card_id: z.string(),
    order_id: z.string(),
    amount: z.string(),
    balance_after: z.string(),
    currency: z.string(),
  }),
  sample: {
    gift_card_id: 'gc_2KqX7mQ2nWc9RtYb1KzLpE',
    order_id: 'ord_2KqX7mQ2nWc9RtYb1KzLpE',
    amount: '80.0000',
    balance_after: '20.0000',
    currency: 'BAM',
  },
  requiredPermission: 'gift_cards:read',
});
export const giftCardBalanceChanged = eventRegistry.define({
  type: 'gift_card.balance_changed',
  emitterModule: 'F13',
  subjectType: 'gift_card',
  description:
    'The balance of a gift card changed (issue, use, refund to the card, adjustment, reversal, expiry).',
  data: z.object({
    gift_card_id: z.string(),
    delta: z.string(),
    balance_after: z.string(),
    currency: z.string(),
    event_type: z.enum(GIFT_CARD_EVENT_TYPES),
  }),
  sample: {
    gift_card_id: 'gc_2KqX7mQ2nWc9RtYb1KzLpE',
    delta: '-80.0000',
    balance_after: '20.0000',
    currency: 'BAM',
    event_type: 'used_in_order' as const,
  },
  requiredPermission: 'gift_cards:read',
});

/** §10.1 `gift_card.expiring`: a reminder day of `gift_card_expiry_reminder_days` was reached. */
export const giftCardExpiring = eventRegistry.define({
  type: 'gift_card.expiring',
  emitterModule: 'F13',
  subjectType: 'gift_card',
  description:
    'An active gift card with a balance expires within one of the reminder days of the store (default 30 and 7).',
  data: z.object({
    gift_card_id: z.string(),
    expires_at: z.iso.datetime(),
    balance: z.string(),
    currency: z.string(),
    /** Whole days until the expiry (rounded up). */
    days_left: z.number().int(),
    /** The reminder day of the settings this reminder is for. */
    reminder_days: z.number().int(),
    code_last4: z.string(),
    issued_to_customer_id: z.string().nullable(),
    issued_to_email: z.string().nullable(),
    recipient_email: z.string().nullable(),
  }),
  sample: {
    gift_card_id: 'gc_2KqX7mQ2nWc9RtYb1KzLpE',
    expires_at: '2027-01-31T23:59:59.999Z',
    balance: '40.0000',
    currency: 'BAM',
    days_left: 30,
    reminder_days: 30,
    code_last4: 'K7QX',
    issued_to_customer_id: 'cus_2KqX7mQ2nWc9RtYb1KzLpE',
    issued_to_email: 'jan@example.ba',
    recipient_email: null,
  },
  requiredPermission: 'gift_cards:read',
  containsPii: true,
});

/** §10.1 `gift_card.expired`: the expiry job forfeited the balance (`expired` ledger entry). */
export const giftCardExpired = eventRegistry.define({
  type: 'gift_card.expired',
  emitterModule: 'F13',
  subjectType: 'gift_card',
  description: 'A gift card reached its expiry; its remaining balance was forfeited.',
  data: z.object({
    gift_card_id: z.string(),
    forfeited_balance: z.string(),
    currency: z.string(),
    expires_at: z.iso.datetime(),
  }),
  sample: {
    gift_card_id: 'gc_2KqX7mQ2nWc9RtYb1KzLpE',
    forfeited_balance: '40.0000',
    currency: 'BAM',
    expires_at: '2027-01-31T23:59:59.999Z',
  },
  requiredPermission: 'gift_cards:read',
});
