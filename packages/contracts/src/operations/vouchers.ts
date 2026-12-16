// F13 vouchers and codes (§5.8 – §5.13, §8.9, §9.3, slice F13.9): voucher CRUD and lifecycle,
// codes (add, generate, import, export, update, bulk), personal code issuance and code batches,
// with their events (§10.1). Handlers: apps/api/src/discounts/voucher*.ts.
//
// The spec names code operations `voucher.code.*`; the registry allows two-part names, so they
// are `voucher_code.*` here, served below `/voucher/{voucher_id}/codes` (see F13 §20).
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { listInput, listOutput } from '../list.js';
import { DISCOUNT_END_REASONS, DISCOUNT_STATUSES, REWARD_VALUE_TYPES } from './discounts.js';
import { registry } from './registry.js';

export const VOUCHER_TYPES = [
  'entire_order',
  'specific_items',
  'shipping',
  'free_gift',
  'promotion',
] as const;
export const VOUCHER_CODE_STATES = [
  'inactive',
  'not_started',
  'expired',
  'used_up',
  'available',
] as const;
export const CODE_CHARSETS = ['crockford32', 'alnum_upper', 'digits'] as const;
export const VOUCHER_APPLICABILITY_ENTITIES = [
  'product',
  'variant',
  'category',
  'collection',
  'brand',
  'product_type',
  'tag',
] as const;
export const CODE_ISSUED_SOURCES = [
  'manual',
  'generated',
  'imported',
  'api',
  'automation',
  'loyalty',
  'referral',
] as const;
export const MAX_INLINE_CODES = 100;
/** `voucher_code.generate` runs in the request up to this many codes, as a batch job above. */
export const MAX_SYNC_GENERATE = 1000;
export const MAX_VOUCHER_APPLICABILITY = 5000;

const Json = z.record(z.string(), z.unknown());
const Nullable = <T extends z.ZodType>(schema: T) => schema.nullable().optional();
/** `vch_…` or `ext:<external_reference>`. */
const Reference = z.string().min(1).max(300);
const Id = z.string().min(1).max(300);
const Money = z.string().regex(/^\d{1,15}(\.\d{1,4})?$/);
const Ids = (max: number) => z.array(z.string().min(1).max(300)).max(max);
/** 4–64 characters `[A-Za-z0-9_-]`; stored upper-case. */
const Code = z.string().trim().min(4).max(64);

const PersonalCodeSettings = z.object({
  prefix: z
    .string()
    .max(10)
    .regex(/^[A-Z0-9-]*$/)
    .optional(),
  length: z.number().int().min(6).max(32).optional(),
  charset: z.enum(CODE_CHARSETS).optional(),
  validity_days: z.number().int().min(1).max(730).nullable().optional(),
  max_uses: z.number().int().min(1).nullable().optional(),
  max_codes_per_customer: z.number().int().min(1).max(100).optional(),
  reuse_existing: z.boolean().optional(),
});

const ListingInput = z.object({
  channel_id: Id,
  reward_value: Nullable(Money),
  max_discount_amount: Nullable(Money),
  min_spent_amount: Nullable(Money),
});
const Listing = z.object({
  channel_id: z.string(),
  currency: z.string(),
  reward_value: z.string().nullable(),
  max_discount_amount: z.string().nullable(),
  min_spent_amount: z.string().nullable(),
});
const ApplicabilityInput = z.object({
  mode: z.enum(['include', 'exclude']).default('include'),
  entity_type: z.enum(VOUCHER_APPLICABILITY_ENTITIES),
  entity_id: Id,
  include_descendants: z.boolean().optional(),
});
const Applicability = z.object({
  mode: z.enum(['include', 'exclude']),
  entity_type: z.enum(VOUCHER_APPLICABILITY_ENTITIES),
  entity_id: z.string(),
  include_descendants: z.boolean(),
});

const VoucherFields = {
  description: Nullable(Json),
  starts_at: Nullable(z.iso.datetime()),
  ends_at: Nullable(z.iso.datetime()),
  source: z.enum(['manual', 'automation', 'loyalty', 'referral', 'api', 'import']).optional(),
  code_mode: z.enum(['shared', 'unique']).optional(),
  reward_value_type: Nullable(z.enum(REWARD_VALUE_TYPES)),
  reward_value: Nullable(Money),
  item_application: z.enum(['each_unit', 'eligible_subtotal', 'cheapest_unit']).optional(),
  max_discounted_units: Nullable(z.number().int().min(1)),
  applicability_predicate: Nullable(Json),
  gift_variant_ids: Ids(10).optional(),
  gift_quantity: z.number().int().min(1).max(10).optional(),
  promotion_id: Nullable(Id),
  shipping_country_codes: z.array(z.string().length(2)).max(250).optional(),
  shipping_method_ids: Ids(100).optional(),
  usage_limit: Nullable(z.number().int().min(1)),
  default_code_max_uses: Nullable(z.number().int().min(1)),
  max_uses_per_customer: Nullable(z.number().int().min(1)),
  new_customers_only: z.boolean().optional(),
  staff_only: z.boolean().optional(),
  requires_login: z.boolean().optional(),
  min_quantity: Nullable(z.number().int().min(1)),
  eligible_customer_group_ids: Ids(50).optional(),
  excluded_customer_group_ids: Ids(50).optional(),
  eligible_segment_ids: Ids(20).optional(),
  eligible_loyalty_tier_ids: Ids(20).optional(),
  combines_with_catalogue: z.boolean().optional(),
  combines_with_line: z.boolean().optional(),
  combines_with_order_promotions: z.boolean().optional(),
  combines_with_other_vouchers: z.boolean().optional(),
  combines_with_shipping: z.boolean().optional(),
  exclude_discounted_items: z.boolean().optional(),
  exclude_price_list_items: z.boolean().optional(),
  budget_amounts: z.record(z.string(), Money).optional(),
  budget_overflow: z.enum(['cap', 'skip']).optional(),
  priority: z.number().int().min(0).max(1000).optional(),
  personal_code_settings: Nullable(PersonalCodeSettings),
  show_in_customer_wallet: z.boolean().optional(),
  external_reference: Nullable(z.string().max(255)),
  metadata: Json.optional(),
  private_metadata: Json.optional(),
  /** Replaces the channel listings when given (usable in a channel iff listed, §5.10). */
  channel_listings: z.array(ListingInput).max(100).optional(),
  /** Replaces the applicability rows when given (§5.11). */
  applicability: z.array(ApplicabilityInput).max(MAX_VOUCHER_APPLICABILITY).optional(),
};

const CodeInput = z.object({
  code: Code,
  max_uses: Nullable(z.number().int().min(1)),
  starts_at: Nullable(z.iso.datetime()),
  expires_at: Nullable(z.iso.datetime()),
  assigned_customer_id: Nullable(Id),
  assigned_email: Nullable(z.email().max(320)),
  metadata: Json.optional(),
});

export const VoucherSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: Json.nullable(),
  type: z.enum(VOUCHER_TYPES),
  status: z.enum(DISCOUNT_STATUSES),
  live_status: z.enum(['live', 'not_started', 'expired', 'inactive']),
  end_reason: z.enum(DISCOUNT_END_REASONS).nullable(),
  starts_at: z.iso.datetime().nullable(),
  ends_at: z.iso.datetime().nullable(),
  started_at: z.iso.datetime().nullable(),
  ended_at: z.iso.datetime().nullable(),
  archived_at: z.iso.datetime().nullable(),
  source: z.string(),
  code_mode: z.enum(['shared', 'unique']),
  reward_value_type: z.enum(REWARD_VALUE_TYPES).nullable(),
  reward_value: z.string().nullable(),
  item_application: z.enum(['each_unit', 'eligible_subtotal', 'cheapest_unit']),
  max_discounted_units: z.number().int().nullable(),
  applicability_predicate: Json.nullable(),
  gift_variant_ids: z.array(z.string()),
  gift_quantity: z.number().int(),
  promotion_id: z.string().nullable(),
  shipping_country_codes: z.array(z.string()),
  shipping_method_ids: z.array(z.string()),
  usage_limit: z.number().int().nullable(),
  usage_count: z.number().int(),
  default_code_max_uses: z.number().int().nullable(),
  max_uses_per_customer: z.number().int().nullable(),
  new_customers_only: z.boolean(),
  staff_only: z.boolean(),
  requires_login: z.boolean(),
  min_quantity: z.number().int().nullable(),
  eligible_customer_group_ids: z.array(z.string()),
  excluded_customer_group_ids: z.array(z.string()),
  eligible_segment_ids: z.array(z.string()),
  eligible_loyalty_tier_ids: z.array(z.string()),
  combines_with_catalogue: z.boolean(),
  combines_with_line: z.boolean(),
  combines_with_order_promotions: z.boolean(),
  combines_with_other_vouchers: z.boolean(),
  combines_with_shipping: z.boolean(),
  exclude_discounted_items: z.boolean(),
  exclude_price_list_items: z.boolean(),
  budget_amounts: z.record(z.string(), z.string()),
  budget_overflow: z.enum(['cap', 'skip']),
  discount_totals: z.record(z.string(), z.string()),
  priority: z.number().int(),
  personal_code_settings: Json.nullable(),
  show_in_customer_wallet: z.boolean(),
  external_reference: z.string().nullable(),
  channel_listings: z.array(Listing),
  applicability: z.array(Applicability),
  /** Codes of the voucher, and those used at least once. */
  codes_count: z.number().int(),
  used_codes_count: z.number().int(),
  /** The code when the voucher has exactly one (a shared code), else null. */
  code: z.string().nullable(),
  metadata: Json,
  private_metadata: Json,
  version: z.number().int(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});
export type Voucher = z.infer<typeof VoucherSchema>;

export const VoucherCodeSchema = z.object({
  id: z.string(),
  voucher_id: z.string(),
  code: z.string(),
  /** Derived (§7.2): inactive → not_started → expired → used_up → available. */
  state: z.enum(VOUCHER_CODE_STATES),
  is_active: z.boolean(),
  max_uses: z.number().int().nullable(),
  use_count: z.number().int(),
  assigned_customer_id: z.string().nullable(),
  assigned_email: z.string().nullable(),
  issued_source: z.enum(CODE_ISSUED_SOURCES),
  issue_reference: z.string().nullable(),
  batch_id: z.string().nullable(),
  starts_at: z.iso.datetime().nullable(),
  expires_at: z.iso.datetime().nullable(),
  first_used_at: z.iso.datetime().nullable(),
  last_used_at: z.iso.datetime().nullable(),
  deactivated_at: z.iso.datetime().nullable(),
  metadata: Json,
  created_at: z.iso.datetime(),
});
export type VoucherCode = z.infer<typeof VoucherCodeSchema>;

export const DiscountCodeBatchSchema = z.object({
  id: z.string(),
  target: z.enum(['voucher_code', 'gift_card']),
  kind: z.enum(['generate', 'import']),
  voucher_id: z.string().nullable(),
  status: z.enum(['pending', 'running', 'completed', 'failed', 'cancelled']),
  params: Json,
  requested_count: z.number().int(),
  created_count: z.number().int(),
  skipped_count: z.number().int(),
  /** Rejected import rows (row, code, error), at most 1 000; the F23 error file joins later. */
  errors: z.array(z.object({ row: z.number().int(), code: z.string(), error: z.string() })),
  started_at: z.iso.datetime().nullable(),
  completed_at: z.iso.datetime().nullable(),
  error: z.string().nullable(),
  created_at: z.iso.datetime(),
});
export type DiscountCodeBatch = z.infer<typeof DiscountCodeBatchSchema>;

// ---------------------------------------------------------------------------------------------
// Vouchers

export const voucherList = registry.define({
  name: 'voucher.list',
  surface: 'admin',
  kind: 'list',
  title: 'List vouchers',
  summary:
    'Vouchers by name with `codes_count` and `used_codes_count`. Filter by status, type, code_mode, source, priority, starts_at, ends_at, usage_count and channel_id (vouchers listed in the channel); `search` matches the name, external reference and codes; sort by name, created_at, ends_at or usage_count.',
  input: listInput(),
  output: listOutput(VoucherSchema),
  permissions: ['discounts:read'],
});

export const voucherGet = registry.define({
  name: 'voucher.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get a voucher',
  summary:
    'One voucher by id or `ext:<external_reference>` with its channel listings, applicability and code counts.',
  input: z.object({ id: Reference }),
  output: VoucherSchema,
  permissions: ['discounts:read'],
});

export const voucherCreate = registry.define({
  name: 'voucher.create',
  surface: 'admin',
  kind: 'create',
  title: 'Create a voucher',
  summary:
    'Creates a voucher as a draft with its channel listings and applicability, and either one shared `code` or up to 100 `codes`. `activate: true` also activates it and needs discounts:publish. A code that exists in the environment is UNIQUE with `details.code`.',
  input: z.object({
    name: z.string().min(1).max(250),
    type: z.enum(VOUCHER_TYPES),
    ...VoucherFields,
    code: Code.optional(),
    codes: z.array(CodeInput).max(MAX_INLINE_CODES).optional(),
    activate: z.boolean().optional(),
  }),
  output: VoucherSchema,
  permissions: ['discounts:write'],
});

export const voucherUpdate = registry.define({
  name: 'voucher.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update a voucher',
  summary:
    'Changes a voucher. `channel_listings` and `applicability` replace the current rows when given. The type cannot change after the first redemption (STATE_TRANSITION). `expected_version` guards against concurrent edits.',
  input: z.object({
    id: Reference,
    name: z.string().min(1).max(250).optional(),
    type: z.enum(VOUCHER_TYPES).optional(),
    ...VoucherFields,
    expected_version: z.number().int().min(1).optional(),
  }),
  output: VoucherSchema,
  permissions: ['discounts:write'],
  supportsExpectedVersion: true,
});

export const voucherDelete = registry.define({
  name: 'voucher.delete',
  surface: 'admin',
  kind: 'delete',
  title: 'Delete a voucher',
  summary:
    'Permanently deletes a voucher and its codes when none was ever redeemed or reserved; otherwise DEPENDENCY (archive it instead).',
  input: z.object({ id: Reference }),
  output: z.object({ deleted: z.literal(true) }),
  permissions: ['discounts:delete'],
  destructive: true,
});

const Transition = (
  name: string,
  title: string,
  summary: string,
  permission: string,
  extra: z.ZodRawShape = {},
) =>
  registry.define({
    name,
    surface: 'admin',
    kind: 'action',
    title,
    summary,
    input: z.object({
      id: Reference,
      expected_version: z.number().int().min(1).optional(),
      ...extra,
    }),
    output: VoucherSchema,
    permissions: [permission],
    supportsExpectedVersion: true,
  });

export const voucherActivate = Transition(
  'voucher.activate',
  'Activate a voucher',
  'Moves a draft to scheduled (start in the future) or active. Requires a listing in at least one channel with its values, the reward the type needs and an end in the future (INVALID with `details.issues`).',
  'discounts:publish',
);
export const voucherUnschedule = Transition(
  'voucher.unschedule',
  'Unschedule a voucher',
  'Moves a scheduled voucher back to draft.',
  'discounts:publish',
);
export const voucherPause = Transition(
  'voucher.pause',
  'Pause a voucher',
  'Pauses an active voucher; its codes stop working until it resumes.',
  'discounts:publish',
  { reason: z.string().max(500).optional() },
);
export const voucherResume = Transition(
  'voucher.resume',
  'Resume a voucher',
  'Resumes a paused voucher, or an ended one whose end was extended and whose usage limit is not reached.',
  'discounts:publish',
  { reason: z.string().max(500).optional() },
);
export const voucherEnd = Transition(
  'voucher.end',
  'End a voucher',
  'Ends an active or paused voucher now (end reason manual).',
  'discounts:publish',
  { reason: z.string().max(500).optional() },
);
export const voucherArchive = Transition(
  'voucher.archive',
  'Archive a voucher',
  'Archives a draft, paused or ended voucher.',
  'discounts:write',
);
export const voucherUnarchive = Transition(
  'voucher.unarchive',
  'Unarchive a voucher',
  'Returns an archived voucher to draft.',
  'discounts:write',
);

export const voucherDuplicate = registry.define({
  name: 'voucher.duplicate',
  surface: 'admin',
  kind: 'action',
  title: 'Duplicate a voucher',
  summary:
    'Creates a draft copy with the listings and applicability; counters, status and external reference are reset. With `copy_codes: true` every code is copied with `code_suffix` appended (codes are unique per environment).',
  input: z.object({
    id: Reference,
    name: z.string().min(1).max(250).optional(),
    copy_codes: z.boolean().default(false),
    /** Appended to each copied code (codes are unique per environment); required with copy_codes. */
    code_suffix: z
      .string()
      .min(1)
      .max(16)
      .regex(/^[A-Za-z0-9_-]+$/)
      .optional(),
  }),
  output: VoucherSchema,
  permissions: ['discounts:write'],
});

export const voucherIssuePersonalCode = registry.define({
  name: 'voucher.issue_personal_code',
  surface: 'admin',
  kind: 'action',
  title: 'Issue a personal code',
  summary:
    'Issues a code of an active or scheduled voucher to one customer or email (§8.9). The same `issue_reference` returns the same code; with `reuse_existing` the newest available code of that customer is returned (`reused: true`). Beyond `max_codes_per_customer` active codes: VOUCHER_PERSONAL_CODE_LIMIT.',
  input: z
    .object({
      id: Reference,
      customer_id: Nullable(Id),
      email: Nullable(z.email().max(320)),
      issue_reference: z.string().min(1).max(128).optional(),
      overrides: z
        .object({
          validity_days: z.number().int().min(1).max(730).optional(),
          max_uses: z.number().int().min(1).optional(),
          prefix: z
            .string()
            .max(10)
            .regex(/^[A-Z0-9-]*$/)
            .optional(),
        })
        .optional(),
    })
    .refine((value) => Boolean(value.customer_id) || Boolean(value.email), {
      path: ['customer_id'],
      error: 'customer_id or email is required',
    }),
  output: z.object({
    code: z.string(),
    voucher_code_id: z.string(),
    expires_at: z.iso.datetime().nullable(),
    reused: z.boolean(),
  }),
  permissions: ['discounts:issue_codes'],
  idempotent: true,
});

// ---------------------------------------------------------------------------------------------
// Codes

export const voucherCodeList = registry.define({
  name: 'voucher_code.list',
  surface: 'admin',
  kind: 'list',
  title: 'List the codes of a voucher',
  summary:
    'Codes of a voucher, newest first, with their derived `state`. Filter by state, is_active, assigned_customer_id, assigned_email, batch_id, issued_source, created_at; `search` matches the code.',
  input: listInput({ voucher_id: Reference }),
  output: listOutput(VoucherCodeSchema),
  permissions: ['discounts:read'],
  http: { method: 'GET', path: '/voucher/{voucher_id}/codes' },
});

export const voucherCodeAdd = registry.define({
  name: 'voucher_code.add',
  surface: 'admin',
  kind: 'action',
  title: 'Add codes to a voucher',
  summary:
    'Adds up to 100 codes. Codes are stored upper-case and are unique per environment across vouchers (UNIQUE with `details.code`). Emits `voucher.codes_created`.',
  input: z.object({
    voucher_id: Reference,
    codes: z.array(CodeInput).min(1).max(MAX_INLINE_CODES),
  }),
  output: z.object({ items: z.array(VoucherCodeSchema) }),
  permissions: ['discounts:write'],
  http: { method: 'POST', path: '/voucher/{voucher_id}/codes' },
});

const GenerateParams = {
  quantity: z.number().int().min(1).max(100_000),
  /** `#` is a random character from the charset; other characters `[A-Z0-9_-]` are literal. */
  pattern: Nullable(
    z
      .string()
      .min(4)
      .max(64)
      .regex(/^[A-Z0-9_#-]+$/),
  ),
  prefix: Nullable(
    z
      .string()
      .max(20)
      .regex(/^[A-Z0-9_-]*$/),
  ),
  suffix: Nullable(
    z
      .string()
      .max(20)
      .regex(/^[A-Z0-9_-]*$/),
  ),
  length: Nullable(z.number().int().min(1).max(32)),
  charset: z.enum(CODE_CHARSETS).default('crockford32'),
  max_uses: Nullable(z.number().int().min(1)),
  starts_at: Nullable(z.iso.datetime()),
  expires_at: Nullable(z.iso.datetime()),
  assign_to_customer_ids: Nullable(Ids(10_000)),
};

export const voucherCodeGenerate = registry.define({
  name: 'voucher_code.generate',
  surface: 'admin',
  kind: 'action',
  title: 'Generate codes',
  summary:
    'Generates random codes from a pattern (`BF-####-####`) or prefix + length + suffix (§8.9). Up to 1 000 codes are created in the request (batch `completed`); more run as a batch job (`pending`, poll `discount_code_batch.get`). CODE_SPACE_TOO_SMALL when the random space is under 100 × quantity. `voucher.codes_created` is emitted once on completion.',
  input: z.object({ voucher_id: Reference, ...GenerateParams }),
  output: DiscountCodeBatchSchema,
  permissions: ['discounts:write'],
  http: { method: 'POST', path: '/voucher/{voucher_id}/codes/generate' },
});

export const voucherCodeImport = registry.define({
  name: 'voucher_code.import',
  surface: 'admin',
  kind: 'action',
  title: 'Import codes',
  summary:
    'Imports codes from a CSV (UTF-8, header row; columns `code` required, `max_uses`, `starts_at`, `expires_at`, `assigned_email`, `assigned_customer`, `metadata.<key>`) given as an uploaded `asset_id` or inline `csv`. Runs as a batch job; rejected rows are listed in the batch `errors`. `skip_duplicates` (default) skips codes that exist, `fail_on_duplicate` fails the batch.',
  input: z
    .object({
      voucher_id: Reference,
      asset_id: Id.optional(),
      /** Inline CSV for small imports (≤ 1 MB). */
      csv: z
        .string()
        .max(1024 * 1024)
        .optional(),
      mode: z.enum(['skip_duplicates', 'fail_on_duplicate']).default('skip_duplicates'),
    })
    .refine((value) => (value.asset_id === undefined) !== (value.csv === undefined), {
      path: ['asset_id'],
      error: 'exactly one of asset_id or csv is required',
    }),
  output: DiscountCodeBatchSchema,
  permissions: ['discounts:write', 'imports:run'],
  http: { method: 'POST', path: '/voucher/{voucher_id}/codes/import' },
});

export const voucherCodeExport = registry.define({
  name: 'voucher_code.export',
  surface: 'admin',
  kind: 'read_action',
  title: 'Export codes',
  summary:
    'Exports the codes of a voucher as CSV (code, state, uses, max_uses, assigned email and customer, first and last use, created_at, batch). Until the F23 export jobs exist the file is returned in the response.',
  input: z.object({
    voucher_id: Reference,
    state: z.array(z.enum(VOUCHER_CODE_STATES)).optional(),
    batch_id: Id.optional(),
    format: z.enum(['csv']).default('csv'),
  }),
  output: z.object({
    format: z.literal('csv'),
    file_name: z.string(),
    row_count: z.number().int(),
    content: z.string(),
  }),
  permissions: ['discounts:export_codes'],
  http: { method: 'POST', path: '/voucher/{voucher_id}/codes/export' },
});

export const voucherCodeUpdate = registry.define({
  name: 'voucher_code.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update a code',
  summary: 'Changes one code: active flag, max uses, window or assignment.',
  input: z.object({
    id: Id,
    is_active: z.boolean().optional(),
    max_uses: Nullable(z.number().int().min(1)),
    starts_at: Nullable(z.iso.datetime()),
    expires_at: Nullable(z.iso.datetime()),
    assigned_customer_id: Nullable(Id),
    assigned_email: Nullable(z.email().max(320)),
    metadata: Json.optional(),
  }),
  output: VoucherCodeSchema,
  permissions: ['discounts:write'],
});

const CodeBulkInput = z
  .object({
    ids: z.array(Id).min(1).max(MAX_INLINE_CODES).optional(),
    batch_id: Id.optional(),
  })
  .refine((value) => (value.ids === undefined) !== (value.batch_id === undefined), {
    path: ['ids'],
    error: 'exactly one of ids or batch_id is required',
  });
const CodeBulkResults = z.object({
  results: z.array(
    z.object({ id: z.string(), ok: z.boolean(), error: z.object({ code: z.string() }).optional() }),
  ),
  count: z.number().int(),
});

export const voucherCodeBulkDeactivate = registry.define({
  name: 'voucher_code.bulk_deactivate',
  surface: 'admin',
  kind: 'action',
  title: 'Deactivate codes in bulk',
  summary: 'Deactivates up to 100 codes, or every code of a batch.',
  input: CodeBulkInput,
  output: CodeBulkResults,
  permissions: ['discounts:write'],
  bulk: true,
});

export const voucherCodeBulkDelete = registry.define({
  name: 'voucher_code.bulk_delete',
  surface: 'admin',
  kind: 'action',
  title: 'Delete codes in bulk',
  summary:
    'Deletes up to 100 codes, or every code of a batch. A code that was ever used or reserved cannot be deleted (DEPENDENCY on that item); deactivate it instead. Emits `voucher.codes_deleted`.',
  input: CodeBulkInput,
  output: CodeBulkResults,
  permissions: ['discounts:delete'],
  bulk: true,
  destructive: true,
});

// ---------------------------------------------------------------------------------------------
// Batches

export const discountCodeBatchGet = registry.define({
  name: 'discount_code_batch.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get a code batch',
  summary: 'One generation or import batch with its progress and rejected rows.',
  input: z.object({ id: Id }),
  output: DiscountCodeBatchSchema,
  permissions: ['discounts:read'],
});

export const discountCodeBatchList = registry.define({
  name: 'discount_code_batch.list',
  surface: 'admin',
  kind: 'list',
  title: 'List code batches',
  summary:
    'Generation and import batches, newest first. Filter by voucher_id, kind, status and created_at.',
  input: listInput(),
  output: listOutput(DiscountCodeBatchSchema),
  permissions: ['discounts:read'],
});

export const discountCodeBatchCancel = registry.define({
  name: 'discount_code_batch.cancel',
  surface: 'admin',
  kind: 'action',
  title: 'Cancel a code batch',
  summary:
    'Cancels a pending batch; codes of a running or completed batch stay (STATE_TRANSITION).',
  input: z.object({ id: Id }),
  output: DiscountCodeBatchSchema,
  permissions: ['discounts:write'],
});

// ---------------------------------------------------------------------------------------------
// Events (§10.1)

export const VoucherEventSchema = VoucherSchema.omit({ private_metadata: true });

const SAMPLE_VOUCHER = {
  id: 'vch_2KqX7mQ2nWc9RtYb1KzLpE',
  name: 'Welcome 10 %',
  description: null,
  type: 'entire_order' as const,
  status: 'active' as const,
  live_status: 'live' as const,
  end_reason: null,
  starts_at: null,
  ends_at: '2026-12-31T22:59:59.000Z',
  started_at: '2026-11-20T10:00:00.000Z',
  ended_at: null,
  archived_at: null,
  source: 'manual',
  code_mode: 'shared' as const,
  reward_value_type: 'percentage' as const,
  reward_value: '10',
  item_application: 'eligible_subtotal' as const,
  max_discounted_units: null,
  applicability_predicate: null,
  gift_variant_ids: [],
  gift_quantity: 1,
  promotion_id: null,
  shipping_country_codes: [],
  shipping_method_ids: [],
  usage_limit: null,
  usage_count: 0,
  default_code_max_uses: null,
  max_uses_per_customer: 1,
  new_customers_only: false,
  staff_only: false,
  requires_login: false,
  min_quantity: null,
  eligible_customer_group_ids: [],
  excluded_customer_group_ids: [],
  eligible_segment_ids: [],
  eligible_loyalty_tier_ids: [],
  combines_with_catalogue: true,
  combines_with_line: true,
  combines_with_order_promotions: true,
  combines_with_other_vouchers: false,
  combines_with_shipping: true,
  exclude_discounted_items: false,
  exclude_price_list_items: true,
  budget_amounts: {},
  budget_overflow: 'cap' as const,
  discount_totals: {},
  priority: 0,
  personal_code_settings: null,
  show_in_customer_wallet: true,
  external_reference: null,
  channel_listings: [],
  applicability: [],
  codes_count: 1,
  used_codes_count: 0,
  code: 'WELCOME10',
  metadata: {},
  version: 1,
  created_at: '2026-11-20T10:00:00.000Z',
  updated_at: '2026-11-20T10:00:00.000Z',
};

const voucherEvent = (type: string, description: string) =>
  eventRegistry.define({
    type,
    emitterModule: 'F13',
    subjectType: 'voucher',
    description,
    data: VoucherEventSchema,
    sample: SAMPLE_VOUCHER,
    requiredPermission: 'discounts:read',
  });

export const voucherCreated = voucherEvent('voucher.created', 'A voucher was created.');
export const voucherUpdated = voucherEvent(
  'voucher.updated',
  'A voucher changed (fields, listings, applicability, a code, unscheduling or unarchiving); `changes` lists the fields.',
);
export const voucherActivated = voucherEvent(
  'voucher.activated',
  'A draft voucher was activated or scheduled.',
);
export const voucherStarted = voucherEvent(
  'voucher.started',
  'A voucher became live (activation or schedule).',
);
export const voucherPaused = voucherEvent('voucher.paused', 'A voucher was paused.');
export const voucherResumed = voucherEvent('voucher.resumed', 'A voucher was resumed.');
export const voucherArchived = voucherEvent('voucher.archived', 'A voucher was archived.');

export const voucherEnded = eventRegistry.define({
  type: 'voucher.ended',
  emitterModule: 'F13',
  subjectType: 'voucher',
  description: 'A voucher ended (schedule, manual, budget or usage limit).',
  data: z.object({ voucher: VoucherEventSchema, end_reason: z.enum(DISCOUNT_END_REASONS) }),
  sample: {
    voucher: { ...SAMPLE_VOUCHER, status: 'ended', end_reason: 'schedule' },
    end_reason: 'schedule',
  },
  requiredPermission: 'discounts:read',
});

export const voucherDeleted = eventRegistry.define({
  type: 'voucher.deleted',
  emitterModule: 'F13',
  subjectType: 'voucher',
  description: 'A voucher that was never redeemed was deleted with its codes.',
  data: z.object({ id: z.string(), name: z.string(), external_reference: z.string().nullable() }),
  sample: { id: 'vch_2KqX7mQ2nWc9RtYb1KzLpE', name: 'Welcome 10 %', external_reference: null },
  requiredPermission: 'discounts:read',
});

export const voucherCodesCreated = eventRegistry.define({
  type: 'voucher.codes_created',
  emitterModule: 'F13',
  subjectType: 'voucher',
  description: 'Codes were added, generated or imported (once per request or batch).',
  data: z.object({ voucher_id: z.string(), batch_id: z.string().nullable(), count: z.number() }),
  sample: { voucher_id: 'vch_2KqX7mQ2nWc9RtYb1KzLpE', batch_id: null, count: 1 },
  requiredPermission: 'discounts:read',
});

export const voucherCodesDeleted = eventRegistry.define({
  type: 'voucher.codes_deleted',
  emitterModule: 'F13',
  subjectType: 'voucher',
  description: 'Codes were deleted; `code_ids` lists at most 100 of them.',
  data: z.object({
    voucher_id: z.string(),
    count: z.number(),
    code_ids: z.array(z.string()),
  }),
  sample: {
    voucher_id: 'vch_2KqX7mQ2nWc9RtYb1KzLpE',
    count: 1,
    code_ids: ['vcc_2KqX7mQ2nWc9RtYb1KzLpE'],
  },
  requiredPermission: 'discounts:read',
});

export const voucherCodeIssued = eventRegistry.define({
  type: 'voucher.code_issued',
  emitterModule: 'F13',
  subjectType: 'voucher',
  description: 'A personal code was issued (F19 renders it into messages).',
  data: z.object({
    voucher_id: z.string(),
    voucher_code_id: z.string(),
    code: z.string(),
    customer_id: z.string().nullable(),
    email: z.string().nullable(),
    expires_at: z.string().nullable(),
    issue_reference: z.string().nullable(),
    issued_by: z.object({ type: z.string(), id: z.string().nullable() }),
  }),
  sample: {
    voucher_id: 'vch_2KqX7mQ2nWc9RtYb1KzLpE',
    voucher_code_id: 'vcc_2KqX7mQ2nWc9RtYb1KzLpE',
    code: 'WB-7K2M9QX4TR',
    customer_id: 'cus_2KqX7mQ2nWc9RtYb1KzLpE',
    email: null,
    expires_at: '2026-12-14T10:00:00.000Z',
    issue_reference: 'jrn-enrollment-42',
    issued_by: { type: 'api_key', id: null },
  },
  requiredPermission: 'discounts:issue_codes',
});

// ---------------------------------------------------------------------------------------------
// Redemptions (§5.12, §7.3, §8.16, slice F13.10)

export const REDEMPTION_STATUSES = ['reserved', 'redeemed', 'released'] as const;
export const RELEASE_REASONS = [
  'checkout_expired',
  'discount_removed',
  'order_cancelled',
  'order_expired',
  'payment_failed',
  'manual',
  'draft_deleted',
] as const;

/** §5.12 `voucher_redemption` (`vrd_…`). */
export const VoucherRedemptionSchema = z.object({
  id: z.string(),
  voucher_id: z.string(),
  voucher_code_id: z.string(),
  code: z.string(),
  channel_id: z.string(),
  currency: z.string(),
  checkout_id: z.string().nullable(),
  order_id: z.string().nullable(),
  customer_id: z.string().nullable(),
  customer_email: z.string().nullable(),
  discount_amount: z.string(),
  status: z.enum(REDEMPTION_STATUSES),
  /** A `reserved` row whose `reserved_until` passed no longer counts (BR-F13-18). */
  reserved_until: z.iso.datetime().nullable(),
  redeemed_at: z.iso.datetime().nullable(),
  released_at: z.iso.datetime().nullable(),
  release_reason: z.enum(RELEASE_REASONS).nullable(),
  is_draft_order: z.boolean(),
  created_at: z.iso.datetime(),
});
export type VoucherRedemption = z.infer<typeof VoucherRedemptionSchema>;

export const voucherRedemptions = registry.define({
  name: 'voucher.redemptions',
  surface: 'admin',
  kind: 'list',
  title: 'List the redemptions of a voucher',
  summary:
    'Reservations and redemptions of a voucher, newest first. Filter by voucher_code_id, status, order_id, customer_id and created_at. A `reserved` row counts against limits only until `reserved_until` (BR-F13-18).',
  input: listInput({ voucher_id: Reference }),
  output: listOutput(VoucherRedemptionSchema),
  permissions: ['discounts:read'],
  http: { method: 'GET', path: '/voucher/{voucher_id}/redemptions' },
});

export const voucherRedemptionRelease = registry.define({
  name: 'voucher_redemption.release',
  surface: 'admin',
  kind: 'action',
  title: 'Release a voucher redemption',
  summary:
    'Releases a reservation or a redemption (§7.3) so the code can be used again; a redeemed row gives its use back to the voucher and code counters. Emits `voucher.code_released`. Already released: STATE_TRANSITION.',
  input: z.object({
    id: Id,
    reason: z.enum(RELEASE_REASONS).default('manual'),
  }),
  output: VoucherRedemptionSchema,
  permissions: ['discounts:write'],
  http: { method: 'POST', path: '/voucher-redemption/{id}/release' },
});

const RedemptionEventSchema = z.object({
  voucher_id: z.string(),
  voucher_code_id: z.string(),
  code: z.string(),
  order_id: z.string().nullable(),
  checkout_id: z.string().nullable(),
  customer_id: z.string().nullable(),
  email: z.string().nullable(),
  channel_id: z.string(),
  discount_amount: z.string(),
  currency: z.string(),
});
const SAMPLE_REDEMPTION_EVENT = {
  voucher_id: 'vch_2KqX7mQ2nWc9RtYb1KzLpE',
  voucher_code_id: 'vcc_2KqX7mQ2nWc9RtYb1KzLpE',
  code: 'WELCOME10',
  order_id: 'ord_2KqX7mQ2nWc9RtYb1KzLpE',
  checkout_id: 'chk_2KqX7mQ2nWc9RtYb1KzLpE',
  customer_id: 'cus_2KqX7mQ2nWc9RtYb1KzLpE',
  email: 'jan@example.ba',
  channel_id: 'chn_2KqX7mQ2nWc9RtYb1KzLpE',
  discount_amount: '20.0000',
  currency: 'BAM',
};

export const voucherCodeRedeemed = eventRegistry.define({
  type: 'voucher.code_redeemed',
  emitterModule: 'F13',
  subjectType: 'voucher',
  description: 'A code was redeemed by an order (once per code, in the order transaction).',
  data: RedemptionEventSchema,
  sample: SAMPLE_REDEMPTION_EVENT,
  requiredPermission: 'discounts:read',
  containsPii: true,
});

export const voucherCodeReleased = eventRegistry.define({
  type: 'voucher.code_released',
  emitterModule: 'F13',
  subjectType: 'voucher',
  description:
    'A reservation or redemption of a code was released (code removed, checkout expired, order cancelled, manual).',
  data: RedemptionEventSchema.extend({
    previous_status: z.enum(['reserved', 'redeemed']),
    release_reason: z.enum(RELEASE_REASONS),
  }),
  sample: {
    ...SAMPLE_REDEMPTION_EVENT,
    previous_status: 'redeemed',
    release_reason: 'order_cancelled',
  },
  requiredPermission: 'discounts:read',
  containsPii: true,
});
