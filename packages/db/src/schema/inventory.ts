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
  primaryKey,
  smallint,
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
import { citext } from './identity.js';
import { product, productVariant } from './products.js';
import { environment } from './tenancy.js';
import { warehouse } from './warehouses.js';

// F10 inventory (slices F10.2, F10.3): `channel_warehouse`, `channel_inventory_settings`,
// `inventory_adjustment_reason`, `stock` and the `stock_movement` ledger. Spec: F10 §5.3–5.5, 5.8, 5.11.
// F10.6/F10.7 add `stock_reservation` and `stock_allocation` (end of file); transfers and
// stocktakes arrive with later slices.

export const ALLOCATION_STRATEGIES = ['prioritize_sorting_order', 'prioritize_high_stock'] as const;
export const ALLOCATE_ON = ['order_created', 'payment'] as const;
export const BACKORDER_POLICIES = ['disallow', 'allow', 'allow_with_limit'] as const;
export const STOCK_DISPLAY_MODES = ['exact', 'low_stock_hint', 'in_out_only'] as const;
export const AVAILABILITY_SCOPES = ['channel', 'channel_and_destination'] as const;

/**
 * F10 §5.3 `channel_warehouse`: which warehouses serve a channel, in allocation priority (`sort`
 * 0..n-1). The unique `(environment_id, channel_id, sort)` is DEFERRABLE INITIALLY DEFERRED so a
 * reorder rewrites all rows in one statement; migration 0048 adds it, Drizzle cannot express it.
 */
export const channelWarehouse = pgTable(
  'channel_warehouse',
  {
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    channel_id: uuid('channel_id')
      .notNull()
      .references(() => channel.id, { onDelete: 'cascade' }),
    warehouse_id: uuid('warehouse_id')
      .notNull()
      .references(() => warehouse.id, { onDelete: 'cascade' }),
    sort: integer('sort').notNull(),
    created_at: timestamptz('created_at').notNull().defaultNow(),
    created_by_type: text('created_by_type').$type<ActorType>(),
    created_by_id: uuid('created_by_id'),
  },
  (t) => [
    tenantIsolation('environment'),
    primaryKey({ columns: [t.channel_id, t.warehouse_id] }),
    check('channel_warehouse_sort_non_negative', sql`${t.sort} >= 0`),
    index('ix_chw_wh').on(t.environment_id, t.warehouse_id),
  ],
);
export type ChannelWarehouseRow = typeof channelWarehouse.$inferSelect;

/** F10 §5.4 `channel_inventory_settings`: the 1:1 inventory policy of a channel. */
export const channelInventorySettings = pgTable(
  'channel_inventory_settings',
  {
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    channel_id: uuid('channel_id')
      .primaryKey()
      .references(() => channel.id, { onDelete: 'cascade' }),
    allocation_strategy: text('allocation_strategy', { enum: ALLOCATION_STRATEGIES })
      .notNull()
      .default('prioritize_sorting_order'),
    allocate_on: text('allocate_on', { enum: ALLOCATE_ON }).notNull().default('order_created'),
    split_allocation_allowed: boolean('split_allocation_allowed').notNull().default(true),
    prefer_single_warehouse_per_order: boolean('prefer_single_warehouse_per_order')
      .notNull()
      .default(true),
    reservation_enabled: boolean('reservation_enabled').notNull().default(false),
    reservation_ttl_minutes: integer('reservation_ttl_minutes').notNull().default(20),
    reservation_authenticated_enabled: boolean('reservation_authenticated_enabled')
      .notNull()
      .default(false),
    reservation_ttl_authenticated_minutes: integer('reservation_ttl_authenticated_minutes'),
    reserve_preorders: boolean('reserve_preorders').notNull().default(true),
    backorder_policy: text('backorder_policy', { enum: BACKORDER_POLICIES })
      .notNull()
      .default('disallow'),
    backorder_limit_default: integer('backorder_limit_default'),
    stock_display_mode: text('stock_display_mode', { enum: STOCK_DISPLAY_MODES })
      .notNull()
      .default('in_out_only'),
    low_stock_threshold_default: integer('low_stock_threshold_default').notNull().default(5),
    availability_scope: text('availability_scope', { enum: AVAILABILITY_SCOPES })
      .notNull()
      .default('channel_and_destination'),
    availability_event_debounce_seconds: integer('availability_event_debounce_seconds')
      .notNull()
      .default(300),
    stock_notifications_enabled: boolean('stock_notifications_enabled').notNull().default(true),
    stock_notification_batch_ratio: numeric('stock_notification_batch_ratio', {
      precision: 6,
      scale: 2,
    })
      .notNull()
      .default('3.00'),
    stock_notification_max_batch: integer('stock_notification_max_batch').notNull().default(500),
    stock_notification_expiry_days: integer('stock_notification_expiry_days').notNull().default(90),
    stock_notification_cooldown_minutes: integer('stock_notification_cooldown_minutes')
      .notNull()
      .default(60),
    updated_at: timestamptz('updated_at').notNull().defaultNow(),
    updated_by_type: text('updated_by_type').$type<ActorType>(),
    updated_by_id: uuid('updated_by_id'),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    tenantIsolation('environment'),
    check(
      'cis_allocation_strategy',
      sql`${t.allocation_strategy} IN ('prioritize_sorting_order','prioritize_high_stock')`,
    ),
    check('cis_allocate_on', sql`${t.allocate_on} IN ('order_created','payment')`),
    check(
      'cis_backorder_policy',
      sql`${t.backorder_policy} IN ('disallow','allow','allow_with_limit')`,
    ),
    check(
      'cis_backorder_limit',
      sql`(${t.backorder_limit_default} IS NULL OR ${t.backorder_limit_default} >= 1)
        AND (${t.backorder_policy} <> 'allow_with_limit' OR ${t.backorder_limit_default} IS NOT NULL)`,
    ),
    check(
      'cis_display_mode',
      sql`${t.stock_display_mode} IN ('exact','low_stock_hint','in_out_only')`,
    ),
    check(
      'cis_availability_scope',
      sql`${t.availability_scope} IN ('channel','channel_and_destination')`,
    ),
    check('cis_reservation_ttl', sql`${t.reservation_ttl_minutes} BETWEEN 1 AND 1440`),
    check(
      'cis_reservation_ttl_auth',
      sql`${t.reservation_ttl_authenticated_minutes} IS NULL OR ${t.reservation_ttl_authenticated_minutes} BETWEEN 1 AND 1440`,
    ),
    check('cis_low_stock_threshold', sql`${t.low_stock_threshold_default} BETWEEN 0 AND 100000`),
    check('cis_debounce', sql`${t.availability_event_debounce_seconds} BETWEEN 0 AND 86400`),
    check('cis_notification_ratio', sql`${t.stock_notification_batch_ratio} BETWEEN 0.1 AND 1000`),
    check('cis_notification_batch', sql`${t.stock_notification_max_batch} BETWEEN 1 AND 10000`),
    check('cis_notification_expiry', sql`${t.stock_notification_expiry_days} BETWEEN 1 AND 365`),
    check(
      'cis_notification_cooldown',
      sql`${t.stock_notification_cooldown_minutes} BETWEEN 0 AND 10080`,
    ),
  ],
);
export type ChannelInventorySettingsRow = typeof channelInventorySettings.$inferSelect;

export const ADJUSTMENT_REASON_KINDS = [
  'receipt',
  'damage',
  'loss',
  'found',
  'correction',
  'return_to_supplier',
  'internal_use',
  'sample',
  'expired',
  'other',
] as const;
export const ADJUSTMENT_DIRECTIONS = ['increase', 'decrease', 'both'] as const;

/** F10 §5.11 `inventory_adjustment_reason`: configurable reason codes; ten are seeded per environment. */
export const inventoryAdjustmentReason = pgTable(
  'inventory_adjustment_reason',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    code: text('code').notNull(),
    name: text('name').notNull(),
    description: text('description'),
    kind: text('kind', { enum: ADJUSTMENT_REASON_KINDS }).notNull().default('other'),
    direction: text('direction', { enum: ADJUSTMENT_DIRECTIONS }).notNull().default('both'),
    requires_note: boolean('requires_note').notNull().default(false),
    captures_unit_cost: boolean('captures_unit_cost').notNull().default(false),
    is_system: boolean('is_system').notNull().default(false),
    is_active: boolean('is_active').notNull().default(true),
    sort: integer('sort').notNull().default(0),
  },
  (t) => [
    tenantIsolation('environment'),
    check('iar_code_format', sql`${t.code} ~ '^[a-z0-9_]{2,64}$'`),
    check('iar_name_length', sql`char_length(${t.name}) BETWEEN 1 AND 100`),
    check('iar_description_length', sql`char_length(${t.description}) <= 500`),
    check(
      'iar_kind',
      sql`${t.kind} IN ('receipt','damage','loss','found','correction','return_to_supplier','internal_use','sample','expired','other')`,
    ),
    check('iar_direction', sql`${t.direction} IN ('increase','decrease','both')`),
    uniqueIndex('ux_iar_code').on(t.environment_id, t.code),
  ],
);
export type InventoryAdjustmentReasonRow = typeof inventoryAdjustmentReason.$inferSelect;

/** F10 §5.5 `stock`: quantities per variant × warehouse. The hot table of the module. */
export const stock = pgTable(
  'stock',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    variant_id: uuid('variant_id')
      .notNull()
      .references(() => productVariant.id, { onDelete: 'restrict' }),
    warehouse_id: uuid('warehouse_id')
      .notNull()
      .references(() => warehouse.id),
    quantity_on_hand: integer('quantity_on_hand').notNull().default(0),
    quantity_allocated: integer('quantity_allocated').notNull().default(0),
    quantity_reserved: integer('quantity_reserved').notNull().default(0),
    quantity_incoming: integer('quantity_incoming').notNull().default(0),
    quantity_available: integer('quantity_available').generatedAlwaysAs(
      sql`quantity_on_hand - quantity_allocated - quantity_reserved`,
    ),
    safety_stock: integer('safety_stock').notNull().default(0),
    low_stock_threshold: integer('low_stock_threshold'),
    reorder_point: integer('reorder_point'),
    reorder_quantity: integer('reorder_quantity'),
    allow_backorder: boolean('allow_backorder'),
    backorder_limit: integer('backorder_limit'),
    bin_location: text('bin_location'),
    unit_cost_amount: numeric('unit_cost_amount', { precision: 19, scale: 4 }),
    cost_currency: char('cost_currency', { length: 3 }),
    low_stock_alert_state: text('low_stock_alert_state', { enum: ['ok', 'alerted'] })
      .notNull()
      .default('ok'),
    low_stock_alerted_at: timestamptz('low_stock_alerted_at'),
    last_counted_at: timestamptz('last_counted_at'),
    last_movement_at: timestamptz('last_movement_at'),
    last_synced_at: timestamptz('last_synced_at'),
  },
  (t) => [
    tenantIsolation('environment'),
    check('stock_on_hand_range', sql`${t.quantity_on_hand} BETWEEN -1000000000 AND 1000000000`),
    check('stock_allocated_non_negative', sql`${t.quantity_allocated} >= 0`),
    check('stock_reserved_non_negative', sql`${t.quantity_reserved} >= 0`),
    check('stock_incoming_non_negative', sql`${t.quantity_incoming} >= 0`),
    check('stock_safety_non_negative', sql`${t.safety_stock} >= 0`),
    check(
      'stock_thresholds_non_negative',
      sql`coalesce(${t.low_stock_threshold}, 0) >= 0 AND coalesce(${t.reorder_point}, 0) >= 0`,
    ),
    check(
      'stock_reorder_quantity',
      sql`${t.reorder_quantity} IS NULL OR ${t.reorder_quantity} >= 1`,
    ),
    check('stock_backorder_limit', sql`${t.backorder_limit} IS NULL OR ${t.backorder_limit} >= 1`),
    check(
      'stock_bin_format',
      sql`${t.bin_location} IS NULL OR (char_length(${t.bin_location}) <= 64 AND ${t.bin_location} ~ '^[A-Za-z0-9._/-]+$')`,
    ),
    check('stock_unit_cost', sql`${t.unit_cost_amount} IS NULL OR ${t.unit_cost_amount} >= 0`),
    check('stock_alert_state', sql`${t.low_stock_alert_state} IN ('ok','alerted')`),
    uniqueIndex('ux_stock_variant_wh').on(t.environment_id, t.variant_id, t.warehouse_id),
    index('ix_stock_wh').on(t.environment_id, t.warehouse_id, t.variant_id),
    index('ix_stock_low')
      .on(t.environment_id, t.warehouse_id)
      .where(
        sql`${t.reorder_point} IS NOT NULL AND ${t.quantity_available} - ${t.safety_stock} <= ${t.reorder_point}`,
      ),
    index('ix_stock_bin')
      .on(t.environment_id, t.warehouse_id, t.bin_location)
      .where(sql`${t.bin_location} IS NOT NULL`),
    index('ix_stock_negative')
      .on(t.environment_id)
      .where(sql`${t.quantity_available} < 0`),
  ],
);
export type StockRow = typeof stock.$inferSelect;

export const MOVEMENT_REASONS = [
  'initial_stock',
  'adjustment',
  'stocktake',
  'import',
  'external_sync',
  'allocation',
  'allocation_release',
  'fulfillment',
  'fulfillment_cancel',
  'return_restock',
  'transfer_out',
  'transfer_in_transit',
  'transfer_in',
  'transfer_loss',
  'transfer_cancel',
  'preorder_conversion',
  'order_import',
  'correction',
] as const;
export type MovementReason = (typeof MOVEMENT_REASONS)[number];

export const MOVEMENT_REFERENCE_TYPES = [
  'order',
  'order_line',
  'fulfillment',
  'return',
  'transfer',
  'stocktake',
  'import_job',
  'bulk_operation',
  'integration_sync',
  'adjustment',
  'system',
] as const;
export type MovementReferenceType = (typeof MOVEMENT_REFERENCE_TYPES)[number];

/**
 * F10 §5.8 `stock_movement` (smv): the immutable ledger, partitioned monthly on `occurred_at`. The
 * partitioning clause, the partitions, `create_stock_movement_partition(month)` and the revoked
 * UPDATE/DELETE grants of the application role are in migration 0048 (Drizzle cannot express them).
 * `stock_id` has no foreign key: a foreign key into a partitioned table is not enforced across
 * partitions (§5.8), the service validates it.
 */
export const stockMovement = pgTable(
  'stock_movement',
  {
    id: uuid('id').$defaultFn(newId).notNull(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    occurred_at: timestamptz('occurred_at').notNull().defaultNow(),
    stock_id: uuid('stock_id').notNull(),
    variant_id: uuid('variant_id').notNull(),
    warehouse_id: uuid('warehouse_id').notNull(),
    reason: text('reason', { enum: MOVEMENT_REASONS }).notNull(),
    on_hand_delta: integer('on_hand_delta').notNull().default(0),
    allocated_delta: integer('allocated_delta').notNull().default(0),
    incoming_delta: integer('incoming_delta').notNull().default(0),
    on_hand_after: integer('on_hand_after').notNull(),
    allocated_after: integer('allocated_after').notNull(),
    reference_type: text('reference_type', { enum: MOVEMENT_REFERENCE_TYPES }),
    reference_id: uuid('reference_id'),
    reference_number: text('reference_number'),
    order_id: uuid('order_id'),
    adjustment_reason_id: uuid('adjustment_reason_id').references(
      () => inventoryAdjustmentReason.id,
    ),
    unit_cost_amount: numeric('unit_cost_amount', { precision: 19, scale: 4 }),
    cost_currency: char('cost_currency', { length: 3 }),
    note: text('note'),
    batch_id: uuid('batch_id'),
    integration_connection_id: uuid('integration_connection_id'),
    idempotency_key: text('idempotency_key'),
    actor_type: text('actor_type').$type<ActorType>().notNull(),
    actor_id: uuid('actor_id'),
  },
  (t) => [
    tenantIsolation('environment'),
    primaryKey({ columns: [t.id, t.occurred_at] }),
    check('stock_movement_note_length', sql`char_length(${t.note}) <= 1000`),
    check('stock_movement_reference_number_length', sql`char_length(${t.reference_number}) <= 64`),
    index('ix_smv_stock').on(t.environment_id, t.stock_id, t.occurred_at.desc()),
    index('ix_smv_variant').on(t.environment_id, t.variant_id, t.occurred_at.desc()),
    index('ix_smv_warehouse').on(t.environment_id, t.warehouse_id, t.occurred_at.desc()),
    index('ix_smv_reference').on(t.environment_id, t.reference_type, t.reference_id),
    index('ix_smv_order')
      .on(t.environment_id, t.order_id)
      .where(sql`${t.order_id} IS NOT NULL`),
    index('ix_smv_batch')
      .on(t.environment_id, t.batch_id)
      .where(sql`${t.batch_id} IS NOT NULL`),
  ],
);
export type StockMovementRow = typeof stockMovement.$inferSelect;

export const AVAILABILITY_STATES = [
  'in_stock',
  'low_stock',
  'out_of_stock',
  'backorder',
  'preorder',
  'not_tracked',
] as const;
export type AvailabilityState = (typeof AVAILABILITY_STATES)[number];

/**
 * F10 §5.15 `variant_channel_availability` (slice F10.5): the materialized state of a variant in a
 * channel, destination-agnostic. Storefront reads, search facets and the debounced transition
 * events (F10.11) read it; `published_state` and `pending_state_since` carry the debounce.
 */
export const variantChannelAvailability = pgTable(
  'variant_channel_availability',
  {
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    variant_id: uuid('variant_id')
      .notNull()
      .references(() => productVariant.id, { onDelete: 'cascade' }),
    channel_id: uuid('channel_id')
      .notNull()
      .references(() => channel.id, { onDelete: 'cascade' }),
    quantity_sellable: integer('quantity_sellable').notNull().default(0),
    quantity_backorderable: integer('quantity_backorderable'),
    quantity_preorderable: integer('quantity_preorderable'),
    click_and_collect_quantity: integer('click_and_collect_quantity').notNull().default(0),
    state: text('state', { enum: AVAILABILITY_STATES }).notNull(),
    state_changed_at: timestamptz('state_changed_at').notNull().defaultNow(),
    published_state: text('published_state', { enum: AVAILABILITY_STATES }).notNull(),
    published_state_at: timestamptz('published_state_at').notNull().defaultNow(),
    pending_state_since: timestamptz('pending_state_since'),
    low_stock_threshold: integer('low_stock_threshold').notNull(),
    computed_at: timestamptz('computed_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    primaryKey({ columns: [t.variant_id, t.channel_id] }),
    check('vca_sellable_non_negative', sql`${t.quantity_sellable} >= 0`),
    check(
      'vca_state',
      sql`${t.state} IN ('in_stock','low_stock','out_of_stock','backorder','preorder','not_tracked')`,
    ),
    check(
      'vca_published_state',
      sql`${t.published_state} IN ('in_stock','low_stock','out_of_stock','backorder','preorder','not_tracked')`,
    ),
    index('ix_vca_state').on(t.environment_id, t.channel_id, t.state),
    index('ix_vca_pending')
      .on(t.environment_id, t.pending_state_since)
      .where(sql`${t.pending_state_since} IS NOT NULL`),
  ],
);
export type VariantChannelAvailabilityRow = typeof variantChannelAvailability.$inferSelect;

/**
 * The recompute queue of §8.12: one row per (variant, channel) whose inputs changed. Written inside
 * the business transaction (an upsert, so a burst of changes dedupes to one row) and drained by the
 * `inventory.availability_recompute` job; a rolled back change leaves no request behind.
 */
export const availabilityRecompute = pgTable(
  'availability_recompute',
  {
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    variant_id: uuid('variant_id')
      .notNull()
      .references(() => productVariant.id, { onDelete: 'cascade' }),
    channel_id: uuid('channel_id')
      .notNull()
      .references(() => channel.id, { onDelete: 'cascade' }),
    requested_at: timestamptz('requested_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    primaryKey({ columns: [t.variant_id, t.channel_id] }),
    index('ix_availability_recompute_due').on(t.requested_at),
  ],
);
export type AvailabilityRecomputeRow = typeof availabilityRecompute.$inferSelect;

// ---------------------------------------------------------------------------------------------
// F10.6 reservations and F10.7 allocations (§5.6, §5.7, 03 C-04)

export const COMMITMENT_KINDS = ['stock', 'preorder'] as const;
export type CommitmentKind = (typeof COMMITMENT_KINDS)[number];

/** 03 C-04: what holds a reservation. Only `checkout_line` is written until F11/F18 drafts exist. */
export const RESERVATION_REFERENCE_TYPES = [
  'checkout_line',
  'post_purchase_offer',
  'draft_order_line',
] as const;
export type ReservationReferenceType = (typeof RESERVATION_REFERENCE_TYPES)[number];

/**
 * F10 §5.6 `stock_reservation`: a short-lived checkout hold (01 §7). Ephemeral, hard-deleted on
 * release, expiry or conversion; `quantity_reserved` of the stock row is the cached Σ.
 * `checkout_id` and `checkout_line_id` have no foreign key yet: `checkout` and `checkout_line`
 * belong to F15.1, whose migration adds `FK … ON DELETE CASCADE` (§5.6).
 */
export const stockReservation = pgTable(
  'stock_reservation',
  {
    id: uuid('id').primaryKey().$defaultFn(newId),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    reference_type: text('reference_type', { enum: RESERVATION_REFERENCE_TYPES })
      .notNull()
      .default('checkout_line'),
    reference_id: uuid('reference_id').notNull(),
    checkout_id: uuid('checkout_id'),
    checkout_line_id: uuid('checkout_line_id'),
    variant_id: uuid('variant_id')
      .notNull()
      .references(() => productVariant.id, { onDelete: 'cascade' }),
    channel_id: uuid('channel_id')
      .notNull()
      .references(() => channel.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: COMMITMENT_KINDS }).notNull().default('stock'),
    stock_id: uuid('stock_id').references(() => stock.id, { onDelete: 'cascade' }),
    warehouse_id: uuid('warehouse_id').references(() => warehouse.id, { onDelete: 'cascade' }),
    quantity: integer('quantity').notNull(),
    quantity_backordered: integer('quantity_backordered').notNull().default(0),
    expires_at: timestamptz('expires_at').notNull(),
    created_at: timestamptz('created_at').notNull().defaultNow(),
    updated_at: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    check(
      'res_reference_type',
      sql`${t.reference_type} IN ('checkout_line','post_purchase_offer','draft_order_line')`,
    ),
    check(
      'res_checkout_line',
      sql`${t.reference_type} <> 'checkout_line' OR (${t.checkout_line_id} = ${t.reference_id} AND ${t.checkout_id} IS NOT NULL)`,
    ),
    check('res_kind', sql`${t.kind} IN ('stock','preorder')`),
    check(
      'res_stock_kind',
      sql`(${t.kind} = 'stock') = (${t.stock_id} IS NOT NULL AND ${t.warehouse_id} IS NOT NULL)`,
    ),
    check('res_quantity_positive', sql`${t.quantity} > 0`),
    check('res_backordered_range', sql`${t.quantity_backordered} BETWEEN 0 AND ${t.quantity}`),
    uniqueIndex('ux_res_line_stock')
      .on(t.environment_id, t.reference_type, t.reference_id, t.stock_id)
      .where(sql`${t.stock_id} IS NOT NULL`),
    uniqueIndex('ux_res_line_pre')
      .on(t.environment_id, t.reference_type, t.reference_id)
      .where(sql`${t.kind} = 'preorder'`),
    index('ix_res_expiry').on(t.environment_id, t.expires_at),
    index('ix_res_stock').on(t.environment_id, t.stock_id),
    index('ix_res_checkout').on(t.environment_id, t.checkout_id),
    index('ix_res_preorder')
      .on(t.environment_id, t.variant_id, t.channel_id)
      .where(sql`${t.kind} = 'preorder'`),
  ],
);
export type StockReservationRow = typeof stockReservation.$inferSelect;

export const ALLOCATION_SOURCES = [
  'order_created',
  'payment',
  'reservation',
  'edit',
  'manual',
  'reallocation',
  'preorder_conversion',
  'import',
] as const;
export type AllocationSource = (typeof ALLOCATION_SOURCES)[number];

/**
 * F10 §5.7 `stock_allocation`: a firm hold of an order line on a stock row (or a preorder hold).
 * `quantity_allocated` of the stock row is the cached Σ of the `stock` kind; rows reaching 0 are
 * deleted in the same transaction (the ledger keeps the history). `order_id` and `order_line_id`
 * have no foreign key yet: `sales_order` and `order_line` belong to F18.1, whose migration adds
 * them (`order_line_id … ON DELETE CASCADE`).
 */
export const stockAllocation = pgTable(
  'stock_allocation',
  {
    id: uuid('id').primaryKey().$defaultFn(newId),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    order_id: uuid('order_id').notNull(),
    order_line_id: uuid('order_line_id').notNull(),
    variant_id: uuid('variant_id')
      .notNull()
      .references(() => productVariant.id),
    channel_id: uuid('channel_id')
      .notNull()
      .references(() => channel.id),
    kind: text('kind', { enum: COMMITMENT_KINDS }).notNull().default('stock'),
    stock_id: uuid('stock_id').references(() => stock.id),
    warehouse_id: uuid('warehouse_id').references(() => warehouse.id),
    quantity: integer('quantity').notNull(),
    quantity_backordered: integer('quantity_backordered').notNull().default(0),
    source: text('source', { enum: ALLOCATION_SOURCES }).notNull(),
    created_at: timestamptz('created_at').notNull().defaultNow(),
    updated_at: timestamptz('updated_at').notNull().defaultNow(),
    created_by_type: text('created_by_type').$type<ActorType>(),
    created_by_id: uuid('created_by_id'),
  },
  (t) => [
    tenantIsolation('environment'),
    check('alloc_kind', sql`${t.kind} IN ('stock','preorder')`),
    check(
      'alloc_stock_kind',
      sql`(${t.kind} = 'stock') = (${t.stock_id} IS NOT NULL AND ${t.warehouse_id} IS NOT NULL)`,
    ),
    check('alloc_quantity_non_negative', sql`${t.quantity} >= 0`),
    check('alloc_backordered_range', sql`${t.quantity_backordered} BETWEEN 0 AND ${t.quantity}`),
    check(
      'alloc_source',
      sql`${t.source} IN ('order_created','payment','reservation','edit','manual','reallocation','preorder_conversion','import')`,
    ),
    uniqueIndex('ux_alloc_line_stock')
      .on(t.environment_id, t.order_line_id, t.stock_id)
      .where(sql`${t.stock_id} IS NOT NULL`),
    uniqueIndex('ux_alloc_line_pre')
      .on(t.environment_id, t.order_line_id)
      .where(sql`${t.kind} = 'preorder'`),
    index('ix_alloc_stock')
      .on(t.environment_id, t.stock_id)
      .where(sql`${t.quantity} > 0`),
    index('ix_alloc_order').on(t.environment_id, t.order_id),
    index('ix_alloc_line').on(t.environment_id, t.order_line_id),
    index('ix_alloc_backorder')
      .on(t.environment_id, t.variant_id)
      .where(sql`${t.quantity_backordered} > 0`),
    index('ix_alloc_preorder')
      .on(t.environment_id, t.variant_id, t.channel_id)
      .where(sql`${t.kind} = 'preorder'`),
  ],
);
export type StockAllocationRow = typeof stockAllocation.$inferSelect;

// ---------------------------------------------------------------------------------------------
// F10.9 transfers: `stock_transfer` (stt) and `stock_transfer_line` (stl). Spec: F10 §5.9, §5.10,
// §7.1. `number` comes from a counter local to this module (`TR-{seq:5}`) until F18 offers the
// generic document sequence as an operation (the slice row allows it).

export const STOCK_TRANSFER_STATUSES = [
  'draft',
  'in_transit',
  'partially_received',
  'received',
  'cancelled',
] as const;
export type StockTransferStatus = (typeof STOCK_TRANSFER_STATUSES)[number];

export const stockTransfer = pgTable(
  'stock_transfer',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    number: text('number').notNull(),
    status: text('status').$type<StockTransferStatus>().notNull().default('draft'),
    source_warehouse_id: uuid('source_warehouse_id')
      .notNull()
      .references(() => warehouse.id),
    destination_warehouse_id: uuid('destination_warehouse_id')
      .notNull()
      .references(() => warehouse.id),
    expected_arrival_on: text('expected_arrival_on'),
    shipped_at: timestamptz('shipped_at'),
    received_at: timestamptz('received_at'),
    cancelled_at: timestamptz('cancelled_at'),
    carrier: text('carrier'),
    tracking_number: text('tracking_number'),
    tracking_url: text('tracking_url'),
    note: text('note'),
    total_quantity: integer('total_quantity').notNull().default(0),
    total_received: integer('total_received').notNull().default(0),
    total_damaged: integer('total_damaged').notNull().default(0),
    total_lost: integer('total_lost').notNull().default(0),
    external_reference: text('external_reference'),
  },
  (t) => [
    tenantIsolation('environment'),
    uniqueIndex('ux_transfer_number').on(t.environment_id, t.number),
    uniqueIndex('ux_transfer_external_reference')
      .on(t.environment_id, t.external_reference)
      .where(sql`${t.external_reference} IS NOT NULL`),
    index('ix_transfer_status').on(t.environment_id, t.status, t.created_at.desc()),
    index('ix_transfer_src').on(t.environment_id, t.source_warehouse_id, t.status),
    index('ix_transfer_dst').on(t.environment_id, t.destination_warehouse_id, t.status),
    check(
      'stock_transfer_status_enum',
      sql`${t.status} in ('draft','in_transit','partially_received','received','cancelled')`,
    ),
    check(
      'stock_transfer_distinct_warehouses',
      sql`${t.source_warehouse_id} <> ${t.destination_warehouse_id}`,
    ),
    check(
      'stock_transfer_expected_arrival_on',
      sql`${t.expected_arrival_on} IS NULL OR ${t.expected_arrival_on} ~ '^\\d{4}-\\d{2}-\\d{2}$'`,
    ),
    check(
      'stock_transfer_totals',
      sql`${t.total_quantity} >= 0 AND ${t.total_received} >= 0 AND ${t.total_damaged} >= 0 AND ${t.total_lost} >= 0`,
    ),
  ],
);
export type StockTransferRow = typeof stockTransfer.$inferSelect;

export const stockTransferLine = pgTable(
  'stock_transfer_line',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    transfer_id: uuid('transfer_id')
      .notNull()
      .references(() => stockTransfer.id, { onDelete: 'cascade' }),
    variant_id: uuid('variant_id')
      .notNull()
      .references(() => productVariant.id),
    quantity: integer('quantity').notNull(),
    quantity_received: integer('quantity_received').notNull().default(0),
    quantity_damaged: integer('quantity_damaged').notNull().default(0),
    quantity_lost: integer('quantity_lost').notNull().default(0),
    unit_cost_amount: numeric('unit_cost_amount', { precision: 19, scale: 4 }),
    cost_currency: char('cost_currency', { length: 3 }),
    sort: integer('sort').notNull().default(0),
    note: text('note'),
  },
  (t) => [
    tenantIsolation('environment'),
    uniqueIndex('ux_transfer_line_variant').on(t.transfer_id, t.variant_id),
    index('ix_transfer_line_variant').on(t.environment_id, t.variant_id),
    check('stock_transfer_line_quantity', sql`${t.quantity} BETWEEN 1 AND 1000000`),
    check(
      'stock_transfer_line_received',
      sql`${t.quantity_received} >= 0 AND ${t.quantity_damaged} >= 0 AND ${t.quantity_lost} >= 0 AND ${t.quantity_received} + ${t.quantity_damaged} + ${t.quantity_lost} <= ${t.quantity}`,
    ),
  ],
);
export type StockTransferLineRow = typeof stockTransferLine.$inferSelect;

// ---------------------------------------------------------------------------------------------
// F10.10 stocktakes: `stocktake` (stc) and `stocktake_line` (scl). Spec: F10 §5.12,
// §5.13, §7.2, §8.10. `number` comes from a counter local to this module (`ST-{seq:5}`).

export const STOCKTAKE_STATUSES = [
  'draft',
  'counting',
  'review',
  'completed',
  'cancelled',
] as const;
export type StocktakeStatus = (typeof STOCKTAKE_STATUSES)[number];
export const STOCKTAKE_LINE_STATUSES = [
  'pending',
  'counted',
  'recount_requested',
  'accepted',
  'skipped',
] as const;
export type StocktakeLineStatus = (typeof STOCKTAKE_LINE_STATUSES)[number];

export type StocktakeScope = {
  type: 'full' | 'partial';
  bin_prefixes?: string[];
  variant_ids?: string[];
  product_type_ids?: string[];
  only_with_movements_since?: string | null;
};

export const stocktake = pgTable(
  'stocktake',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    number: text('number').notNull(),
    name: text('name').notNull(),
    warehouse_id: uuid('warehouse_id')
      .notNull()
      .references(() => warehouse.id),
    status: text('status').$type<StocktakeStatus>().notNull().default('draft'),
    scope: jsonb('scope').$type<StocktakeScope>().notNull().default({ type: 'full' }),
    is_blind: boolean('is_blind').notNull().default(true),
    include_zero_stock: boolean('include_zero_stock').notNull().default(false),
    snapshot_at: timestamptz('snapshot_at'),
    started_at: timestamptz('started_at'),
    submitted_at: timestamptz('submitted_at'),
    completed_at: timestamptz('completed_at'),
    cancelled_at: timestamptz('cancelled_at'),
    assigned_user_ids: uuid('assigned_user_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    note: text('note'),
    line_count: integer('line_count').notNull().default(0),
    counted_line_count: integer('counted_line_count').notNull().default(0),
    variance_units_net: integer('variance_units_net'),
    variance_units_abs: integer('variance_units_abs'),
    variance_value_amount: numeric('variance_value_amount', { precision: 19, scale: 4 }),
    cost_currency: char('cost_currency', { length: 3 }),
  },
  (t) => [
    tenantIsolation('environment'),
    uniqueIndex('ux_stocktake_number').on(t.environment_id, t.number),
    index('ix_stocktake_wh_status').on(t.environment_id, t.warehouse_id, t.status),
    check(
      'stocktake_status_enum',
      sql`${t.status} in ('draft','counting','review','completed','cancelled')`,
    ),
    check('stocktake_name_length', sql`char_length(${t.name}) BETWEEN 1 AND 200`),
  ],
);
export type StocktakeRow = typeof stocktake.$inferSelect;

export const stocktakeLine = pgTable(
  'stocktake_line',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    stocktake_id: uuid('stocktake_id')
      .notNull()
      .references(() => stocktake.id, { onDelete: 'cascade' }),
    variant_id: uuid('variant_id')
      .notNull()
      .references(() => productVariant.id),
    stock_id: uuid('stock_id').references(() => stock.id),
    bin_location: text('bin_location'),
    expected_quantity: integer('expected_quantity').notNull().default(0),
    counted_quantity: integer('counted_quantity'),
    counted_at: timestamptz('counted_at'),
    counted_by_type: text('counted_by_type').$type<ActorType>(),
    counted_by_id: uuid('counted_by_id'),
    count_history: jsonb('count_history')
      .$type<{ qty: number; at: string; by: string | null }[]>()
      .notNull()
      .default([]),
    system_quantity_at_count: integer('system_quantity_at_count'),
    adjustment_quantity: integer('adjustment_quantity'),
    status: text('status').$type<StocktakeLineStatus>().notNull().default('pending'),
    is_added: boolean('is_added').notNull().default(false),
    note: text('note'),
  },
  (t) => [
    tenantIsolation('environment'),
    uniqueIndex('ux_stocktake_line_variant').on(t.stocktake_id, t.variant_id),
    index('ix_stocktake_line_bin').on(t.stocktake_id, t.bin_location, t.variant_id),
    index('ix_stocktake_line_status').on(t.stocktake_id, t.status),
    index('ix_stocktake_line_stock').on(t.stock_id),
    check(
      'stocktake_line_status_enum',
      sql`${t.status} in ('pending','counted','recount_requested','accepted','skipped')`,
    ),
    check(
      'stocktake_line_counted_range',
      sql`${t.counted_quantity} IS NULL OR ${t.counted_quantity} BETWEEN 0 AND 1000000000`,
    ),
  ],
);
export type StocktakeLineRow = typeof stocktakeLine.$inferSelect;

/** F10 §5.14 `stock_notification_request` (`snr`): "notify me when back in stock" (slice F10.12). */
export const STOCK_NOTIFICATION_STATUSES = [
  'pending',
  'queued',
  'notified',
  'cancelled',
  'expired',
  'failed',
] as const;
export const STOCK_NOTIFICATION_SOURCES = [
  'storefront',
  'admin',
  'api',
  'import',
  'automation',
] as const;
export const STOCK_NOTIFICATION_DELIVERY = ['email', 'sms', 'push'] as const;

export const stockNotificationRequest = pgTable(
  'stock_notification_request',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    variant_id: uuid('variant_id')
      .notNull()
      .references(() => productVariant.id, { onDelete: 'cascade' }),
    product_id: uuid('product_id')
      .notNull()
      .references(() => product.id, { onDelete: 'cascade' }),
    channel_id: uuid('channel_id')
      .notNull()
      .references(() => channel.id, { onDelete: 'cascade' }),
    customer_id: uuid('customer_id').references(() => customer.id, { onDelete: 'set null' }),
    email: citext('email'),
    phone: text('phone'),
    delivery_channel: text('delivery_channel', { enum: STOCK_NOTIFICATION_DELIVERY })
      .notNull()
      .default('email'),
    locale: text('locale').notNull(),
    status: text('status', { enum: STOCK_NOTIFICATION_STATUSES }).notNull().default('pending'),
    source: text('source', { enum: STOCK_NOTIFICATION_SOURCES }).notNull(),
    marketing_opt_in: boolean('marketing_opt_in').notNull().default(false),
    consent_reference: text('consent_reference'),
    consent_text_version: text('consent_text_version'),
    expires_at: timestamptz('expires_at').notNull(),
    queued_at: timestamptz('queued_at'),
    notified_at: timestamptz('notified_at'),
    message_id: uuid('message_id'),
    dispatch_wave_id: uuid('dispatch_wave_id'),
    attempts: smallint('attempts').notNull().default(0),
    last_error: text('last_error'),
    cancel_token_hash: text('cancel_token_hash').notNull(),
    request_ip_hash: text('request_ip_hash'),
  },
  (t) => [
    tenantIsolation('environment'),
    check(
      'snr_recipient',
      sql`(${t.delivery_channel} <> 'email' OR ${t.email} IS NOT NULL) AND (${t.delivery_channel} <> 'sms' OR ${t.phone} IS NOT NULL) AND (${t.delivery_channel} <> 'push' OR ${t.customer_id} IS NOT NULL)`,
    ),
    check('snr_attempts', sql`${t.attempts} BETWEEN 0 AND 5`),
    uniqueIndex('ux_snr_active_email')
      .on(t.environment_id, t.variant_id, t.channel_id, t.email)
      .where(sql`${t.status} IN ('pending','queued') AND ${t.email} IS NOT NULL`),
    uniqueIndex('ux_snr_active_phone')
      .on(t.environment_id, t.variant_id, t.channel_id, t.phone)
      .where(sql`${t.status} IN ('pending','queued') AND ${t.phone} IS NOT NULL`),
    index('ix_snr_fifo')
      .on(t.environment_id, t.variant_id, t.channel_id, t.created_at)
      .where(sql`${t.status} = 'pending'`),
    index('ix_snr_customer').on(t.environment_id, t.customer_id),
  ],
);
export type StockNotificationRequestRow = typeof stockNotificationRequest.$inferSelect;
