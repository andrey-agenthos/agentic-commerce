import { sql } from 'drizzle-orm';
import {
  boolean,
  char,
  check,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import {
  environmentId,
  standardColumns,
  tenantIsolation,
  timestamptz,
  type ActorType,
} from '../columns.js';
import { newId } from '../id.js';
import { channel } from './channels.js';
import { customer } from './customers.js';
import { customerGroup } from './customer-groups.js';
import { product, productVariant } from './products.js';
import { currency } from './reference-data.js';
import { environment } from './tenancy.js';

// F12 §5.7–5.9, slice F12.7: `price_list`, `price_list_entry`, `price_list_assignment`.
// `price_list_assignment.customer_group_id` references F14.7 `customer_group` (ON DELETE RESTRICT,
// F12 §5.9): a referenced group is deleted only after its assignments are removed.

export const PRICE_LIST_TYPES = ['override', 'percent_adjust'] as const;
export const PRICE_LIST_ADJUST_BASES = ['price', 'compare_at', 'cost'] as const;
export const PRICE_LIST_ROUNDINGS = [
  'none',
  'nearest_unit',
  'up_to_99',
  'up_to_95',
  'up_to_90',
  'up_to_00',
  'nearest_5',
  'nearest_10',
] as const;
export const PRICE_LIST_TIER_BASES = ['variant', 'product'] as const;
export const PRICE_LIST_PROMOTION_POLICIES = ['exclusive', 'stack', 'best_of'] as const;
export const PRICE_LIST_COMPARE_AT_MODES = ['none', 'base_price', 'entry'] as const;
export const PRICE_LIST_STATUSES = ['draft', 'active', 'archived'] as const;
/** The time-derived state of an active list the scheduler last announced (F12 §7.2). */
export const PRICE_LIST_ANNOUNCED_STATES = ['scheduled', 'live', 'ended'] as const;
export const PRICE_LIST_ASSIGNEE_TYPES = [
  'customer_group',
  'customer',
  'channel_audience',
] as const;
export const PRICE_LIST_AUDIENCE_SCOPES = ['everyone', 'logged_in'] as const;

/** `adjust_scope` of F12 §5.7.1. */
export type PriceListScope = {
  all: boolean;
  category_ids?: string[] | undefined;
  include_subcategories?: boolean | undefined;
  collection_ids?: string[] | undefined;
  product_type_ids?: string[] | undefined;
  brand_ids?: string[] | undefined;
  product_ids?: string[] | undefined;
  variant_ids?: string[] | undefined;
  exclude?:
    | {
        brand_ids?: string[] | undefined;
        product_ids?: string[] | undefined;
        variant_ids?: string[] | undefined;
        collection_ids?: string[] | undefined;
      }
    | undefined;
};

function oneOf(name: string, column: unknown, values: readonly string[]) {
  const list = sql.raw(values.map((value) => `'${value}'`).join(', '));
  return check(name, sql`${column as never} IN (${list})`);
}

export const priceList = pgTable(
  'price_list',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    code: text('code').notNull(),
    description: text('description'),
    storefront_label: text('storefront_label'),
    /** NULL = every channel whose currency is `currency`. */
    channel_id: uuid('channel_id').references(() => channel.id, { onDelete: 'cascade' }),
    currency: char('currency', { length: 3 })
      .notNull()
      .references(() => currency.code),
    type: text('type', { enum: PRICE_LIST_TYPES }).notNull().default('override'),
    adjust_percent: numeric('adjust_percent', { precision: 7, scale: 4 }),
    adjust_basis: text('adjust_basis', { enum: PRICE_LIST_ADJUST_BASES })
      .notNull()
      .default('price'),
    adjust_scope: jsonb('adjust_scope').$type<PriceListScope>().notNull().default({ all: true }),
    rounding: text('rounding', { enum: PRICE_LIST_ROUNDINGS }).notNull().default('none'),
    tier_quantity_basis: text('tier_quantity_basis', { enum: PRICE_LIST_TIER_BASES })
      .notNull()
      .default('variant'),
    priority: integer('priority').notNull().default(0),
    cap_at_base_price: boolean('cap_at_base_price').notNull().default(true),
    allow_catalogue_promotions: boolean('allow_catalogue_promotions').notNull().default(false),
    promotion_policy: text('promotion_policy', { enum: PRICE_LIST_PROMOTION_POLICIES })
      .notNull()
      .default('exclusive'),
    allow_order_discounts: boolean('allow_order_discounts').notNull().default(true),
    report_as_discount: boolean('report_as_discount').notNull().default(false),
    compare_at_mode: text('compare_at_mode', { enum: PRICE_LIST_COMPARE_AT_MODES })
      .notNull()
      .default('base_price'),
    is_consumer_facing: boolean('is_consumer_facing').notNull().default(false),
    valid_from: timestamptz('valid_from'),
    valid_until: timestamptz('valid_until'),
    status: text('status', { enum: PRICE_LIST_STATUSES }).notNull().default('draft'),
    /** Scheduler bookkeeping (F12 §7.2, BR-F12-52): the state last announced for an active list. */
    announced_state: text('announced_state', { enum: PRICE_LIST_ANNOUNCED_STATES }),
    entry_count: integer('entry_count').notNull().default(0),
    external_reference: text('external_reference'),
  },
  (t) => [
    tenantIsolation('environment'),
    uniqueIndex('uq_prl_code').on(t.environment_id, t.code),
    uniqueIndex('uq_prl_name').on(t.environment_id, sql`lower(${t.name})`),
    uniqueIndex('uq_prl_extref')
      .on(t.environment_id, t.external_reference)
      .where(sql`${t.external_reference} is not null`),
    index('ix_prl_active').on(
      t.environment_id,
      t.status,
      t.currency,
      t.channel_id,
      sql`${t.priority} desc`,
    ),
    oneOf('price_list_type_enum', t.type, PRICE_LIST_TYPES),
    oneOf('price_list_adjust_basis_enum', t.adjust_basis, PRICE_LIST_ADJUST_BASES),
    oneOf('price_list_rounding_enum', t.rounding, PRICE_LIST_ROUNDINGS),
    oneOf('price_list_tier_basis_enum', t.tier_quantity_basis, PRICE_LIST_TIER_BASES),
    oneOf('price_list_promotion_policy_enum', t.promotion_policy, PRICE_LIST_PROMOTION_POLICIES),
    oneOf('price_list_compare_at_mode_enum', t.compare_at_mode, PRICE_LIST_COMPARE_AT_MODES),
    oneOf('price_list_status_enum', t.status, PRICE_LIST_STATUSES),
    check(
      'price_list_announced_state_enum',
      sql`${t.announced_state} is null or ${t.announced_state} in ('scheduled', 'live', 'ended')`,
    ),
    check('price_list_name_length', sql`char_length(${t.name}) between 1 and 100`),
    check('price_list_code_length', sql`char_length(${t.code}) between 1 and 64`),
    check('price_list_description_length', sql`char_length(${t.description}) <= 1000`),
    check('price_list_label_length', sql`char_length(${t.storefront_label}) <= 64`),
    check('price_list_priority_range', sql`${t.priority} between -1000 and 1000`),
    check(
      'price_list_adjust_percent',
      sql`(${t.type} = 'percent_adjust') = (${t.adjust_percent} is not null)
        and (${t.adjust_percent} is null or ${t.adjust_percent} between -99.9999 and 1000)`,
    ),
    check(
      'price_list_validity',
      sql`${t.valid_until} is null or ${t.valid_from} is null or ${t.valid_until} > ${t.valid_from}`,
    ),
    check(
      'price_list_promotion_flags',
      sql`${t.promotion_policy} = 'exclusive' or ${t.allow_catalogue_promotions}`,
    ),
    check('price_list_scope_object', sql`jsonb_typeof(${t.adjust_scope}) = 'object'`),
  ],
);

export const priceListEntry = pgTable(
  'price_list_entry',
  {
    id: uuid('id').primaryKey().$defaultFn(newId),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    price_list_id: uuid('price_list_id')
      .notNull()
      .references(() => priceList.id, { onDelete: 'cascade' }),
    variant_id: uuid('variant_id').references(() => productVariant.id, { onDelete: 'cascade' }),
    product_id: uuid('product_id').references(() => product.id, { onDelete: 'cascade' }),
    min_quantity: integer('min_quantity').notNull().default(1),
    price_amount: numeric('price_amount', { precision: 19, scale: 4 }),
    adjust_percent: numeric('adjust_percent', { precision: 7, scale: 4 }),
    compare_at_amount: numeric('compare_at_amount', { precision: 19, scale: 4 }),
    currency: char('currency', { length: 3 }).notNull(),
    created_at: timestamptz('created_at').notNull().defaultNow(),
    updated_at: timestamptz('updated_at')
      .notNull()
      .defaultNow()
      .$onUpdateFn(() => new Date()),
    created_by_type: text('created_by_type').$type<ActorType>(),
    created_by_id: uuid('created_by_id'),
    updated_by_type: text('updated_by_type').$type<ActorType>(),
    updated_by_id: uuid('updated_by_id'),
  },
  (t) => [
    tenantIsolation('environment'),
    uniqueIndex('uq_ple').on(
      t.environment_id,
      t.price_list_id,
      sql`coalesce(${t.variant_id}, ${t.product_id})`,
      t.min_quantity,
    ),
    index('ix_ple_variant').on(t.environment_id, t.variant_id, t.price_list_id),
    index('ix_ple_product').on(t.environment_id, t.product_id, t.price_list_id),
    check('price_list_entry_target', sql`(${t.variant_id} is null) <> (${t.product_id} is null)`),
    check(
      'price_list_entry_value',
      sql`(${t.price_amount} is null) <> (${t.adjust_percent} is null)`,
    ),
    check('price_list_entry_min_quantity', sql`${t.min_quantity} between 1 and 1000000`),
    check(
      'price_list_entry_amounts',
      sql`(${t.price_amount} is null or ${t.price_amount} >= 0)
        and (${t.adjust_percent} is null or ${t.adjust_percent} between -99.9999 and 1000)
        and (${t.compare_at_amount} is null or ${t.compare_at_amount} >= 0)`,
    ),
  ],
);

export const priceListAssignment = pgTable(
  'price_list_assignment',
  {
    id: uuid('id').primaryKey().$defaultFn(newId),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    price_list_id: uuid('price_list_id')
      .notNull()
      .references(() => priceList.id, { onDelete: 'cascade' }),
    assignee_type: text('assignee_type', { enum: PRICE_LIST_ASSIGNEE_TYPES }).notNull(),
    customer_group_id: uuid('customer_group_id').references(() => customerGroup.id, {
      onDelete: 'restrict',
    }),
    customer_id: uuid('customer_id').references(() => customer.id, { onDelete: 'cascade' }),
    audience_scope: text('audience_scope', { enum: PRICE_LIST_AUDIENCE_SCOPES }),
    created_at: timestamptz('created_at').notNull().defaultNow(),
    created_by_type: text('created_by_type').$type<ActorType>(),
    created_by_id: uuid('created_by_id'),
  },
  (t) => [
    tenantIsolation('environment'),
    uniqueIndex('uq_pla_group')
      .on(t.environment_id, t.price_list_id, t.customer_group_id)
      .where(sql`${t.assignee_type} = 'customer_group'`),
    uniqueIndex('uq_pla_customer')
      .on(t.environment_id, t.price_list_id, t.customer_id)
      .where(sql`${t.assignee_type} = 'customer'`),
    uniqueIndex('uq_pla_audience')
      .on(t.environment_id, t.price_list_id)
      .where(sql`${t.assignee_type} = 'channel_audience'`),
    index('ix_pla_group').on(t.environment_id, t.customer_group_id),
    index('ix_pla_customer').on(t.environment_id, t.customer_id),
    oneOf('price_list_assignment_type_enum', t.assignee_type, PRICE_LIST_ASSIGNEE_TYPES),
    check(
      'price_list_assignment_shape',
      sql`(${t.assignee_type} = 'customer_group') = (${t.customer_group_id} is not null)
        and (${t.assignee_type} = 'customer') = (${t.customer_id} is not null)
        and (${t.assignee_type} = 'channel_audience') = (${t.audience_scope} is not null)`,
    ),
    check(
      'price_list_assignment_audience_enum',
      sql`${t.audience_scope} is null or ${t.audience_scope} in ('everyone', 'logged_in')`,
    ),
  ],
);
