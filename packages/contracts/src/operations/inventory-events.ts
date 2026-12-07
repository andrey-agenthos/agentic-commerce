// F10 §8.12, §8.19, §10.1 availability transition events and reconciliation (slice F10.11).
// Handlers: apps/api/src/inventory/availability-events.ts and reconciliation*.ts.
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { registry } from './registry.js';

const Reference = z.string().min(1).max(300);

export const AVAILABILITY_EVENT_SCOPES = ['channel', 'click_and_collect'] as const;

const TransitionData = {
  variant_id: z.string(),
  product_id: z.string(),
  sku: z.string().nullable(),
  channel_id: z.string(),
  /** `channel`: the channel's sellable state; `click_and_collect`: pickup stock crossed zero. */
  scope: z.enum(AVAILABILITY_EVENT_SCOPES),
  previous_state: z.string(),
  state: z.string(),
};

export const variantOutOfStock = eventRegistry.define({
  type: 'variant.out_of_stock',
  emitterModule: 'F10',
  subjectType: 'product_variant',
  channelScoped: true,
  description:
    'A variant stopped being purchasable in a channel and stayed so for the debounce window (BR-F10-66, §8.12). With `scope = click_and_collect` the pickup stock of the channel fell to zero.',
  data: z.object({ ...TransitionData, occurred_at: z.string() }),
  sample: {
    variant_id: 'var_2KqX7mQ2nWc9RtYb1KzLpE',
    product_id: 'prd_2KqX7mQ2nWc9RtYb1KzLpE',
    sku: 'TSHIRT-RED-M',
    channel_id: 'chn_2KqX7mQ2nWc9RtYb1KzLpE',
    scope: 'channel',
    previous_state: 'in_stock',
    state: 'out_of_stock',
    occurred_at: '2026-12-01T10:00:00.000Z',
  },
  requiredPermission: 'inventory:read',
});

export const variantBackInStock = eventRegistry.define({
  type: 'variant.back_in_stock',
  emitterModule: 'F10',
  subjectType: 'product_variant',
  channelScoped: true,
  description:
    'A variant became purchasable again in a channel and stayed so for the debounce window (BR-F10-66, §8.12). Notify-me requests (F10.12) are dispatched from it.',
  data: z.object({
    ...TransitionData,
    quantity_sellable: z.number().int().nullable(),
    pending_notification_requests: z.number().int(),
  }),
  sample: {
    variant_id: 'var_2KqX7mQ2nWc9RtYb1KzLpE',
    product_id: 'prd_2KqX7mQ2nWc9RtYb1KzLpE',
    sku: 'TSHIRT-RED-M',
    channel_id: 'chn_2KqX7mQ2nWc9RtYb1KzLpE',
    scope: 'channel',
    previous_state: 'out_of_stock',
    state: 'in_stock',
    quantity_sellable: 12,
    pending_notification_requests: 0,
  },
  requiredPermission: 'inventory:read',
});

export const variantLowStock = eventRegistry.define({
  type: 'variant.low_stock',
  emitterModule: 'F10',
  subjectType: 'product_variant',
  channelScoped: true,
  description:
    'The channel state of a variant went from in stock to low stock and stayed so for the debounce window (BR-F10-67).',
  data: z.object({
    variant_id: z.string(),
    channel_id: z.string(),
    quantity_sellable: z.number().int(),
    threshold: z.number().int(),
  }),
  sample: {
    variant_id: 'var_2KqX7mQ2nWc9RtYb1KzLpE',
    channel_id: 'chn_2KqX7mQ2nWc9RtYb1KzLpE',
    quantity_sellable: 3,
    threshold: 5,
  },
  requiredPermission: 'inventory:read',
});

export const RECONCILED_FIELDS = [
  'quantity_on_hand',
  'quantity_allocated',
  'quantity_reserved',
  'quantity_incoming',
] as const;

export const inventoryReconciliationDriftDetected = eventRegistry.define({
  type: 'inventory.reconciliation.drift_detected',
  emitterModule: 'F10',
  subjectType: 'stock',
  description:
    'The reconciliation job found a cached stock quantity that disagrees with its source (ledger, allocations, reservations) and corrected it (§8.19). An operations alert: drift means a bug or a manual database change.',
  data: z.object({
    stock_id: z.string(),
    field: z.enum(RECONCILED_FIELDS),
    cached: z.number().int(),
    computed: z.number().int(),
  }),
  sample: {
    stock_id: 'stk_2KqX7mQ2nWc9RtYb1KzLpE',
    field: 'quantity_allocated',
    cached: 7,
    computed: 5,
  },
  requiredPermission: 'inventory:read',
});

export const inventoryReconciliationCompleted = eventRegistry.define({
  type: 'inventory.reconciliation.completed',
  emitterModule: 'F10',
  subjectType: 'environment',
  description: 'A reconciliation run finished (§8.19).',
  data: z.object({
    rows_checked: z.number().int(),
    drifts: z.number().int(),
    full: z.boolean(),
  }),
  sample: { rows_checked: 1200, drifts: 0, full: false },
  requiredPermission: 'inventory:read',
});

export const inventoryReconcile = registry.define({
  name: 'inventory.reconcile',
  surface: 'admin',
  kind: 'action',
  title: 'Reconcile cached stock quantities',
  summary:
    'Recomputes the cached quantities of stock rows from their sources (§8.19): on hand and incoming from the ledger, allocated from allocations, reserved from active reservations. Rows changed in the last 48 hours, or all rows with `full`; `warehouse_id` limits the run. Each mismatch of on hand, allocated or incoming is fixed by a `correction` movement and reported with `inventory.reconciliation.drift_detected`; reserved drift is fixed silently. Runs nightly as well.',
  input: z.object({ warehouse_id: Reference.optional(), full: z.boolean().optional() }),
  output: z.object({
    rows_checked: z.number().int(),
    drifts: z.array(
      z.object({
        stock_id: z.string(),
        field: z.enum(RECONCILED_FIELDS),
        cached: z.number().int(),
        computed: z.number().int(),
      }),
    ),
  }),
  permissions: ['inventory:settings'],
  http: { method: 'POST', path: '/inventory/reconcile' },
});
