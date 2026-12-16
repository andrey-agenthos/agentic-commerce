import { defineOperation, listInput, listOutput } from '@commerce/contracts';
import { z } from 'zod';
import type { ListDefinition, ListRow } from '../src/shared/list';
import { defineMessage } from '../src/shared/i18n';

/**
 * A sample list of the F25.4 framework tests: the orders list as F25 stubbed it before F18. The
 * real definition (`src/features/orders`) follows the F18 contract; these tests prove the
 * framework, so they keep a fixed definition of their own.
 */
const Money = z.object({ amount: z.string(), currency: z.string().length(3) });

export const OrderListItemSchema = z.object({
  id: z.string(),
  number: z.string(),
  created_at: z.string(),
  customer: z.object({ name: z.string().nullable(), email: z.string() }).nullable(),
  channel: z.object({ code: z.string(), color: z.string() }),
  total: Money,
  charge_status: z.string(),
  fulfillment_status: z.string(),
  tags: z.array(z.string()),
  metadata: z.record(z.string(), z.string()).default({}),
  version: z.number().int(),
});
export type OrderListItem = z.infer<typeof OrderListItemSchema>;

const sampleOrderList = defineOperation({
  name: 'order.list',
  surface: 'admin',
  kind: 'list',
  title: 'List orders',
  summary: 'Lists the orders of the environment (stub until F18).',
  input: listInput({
    status: z.string().optional(),
  }),
  output: listOutput(OrderListItemSchema),
  permissions: ['orders:read'],
  channelScoped: true,
});

const m = {
  title: defineMessage({ key: 'orders.title', source: 'Orders' }),
  resource: defineMessage({ key: 'orders.resource', source: 'Orders' }),
  count: defineMessage({ key: 'orders.count', source: '{count} orders' }),
  emptyTitle: defineMessage({ key: 'orders.empty.title', source: 'No orders yet' }),
  emptyBody: defineMessage({
    key: 'orders.empty.body',
    source: 'Orders from your storefront will show up here.',
  }),
  createDraft: defineMessage({ key: 'orders.create_draft', source: 'Create draft order' }),
  columns: {
    number: defineMessage({ key: 'orders.column.number', source: 'Order' }),
    createdAt: defineMessage({ key: 'orders.column.created_at', source: 'Date' }),
    customer: defineMessage({ key: 'orders.column.customer', source: 'Customer' }),
    channel: defineMessage({ key: 'orders.column.channel', source: 'Channel' }),
    total: defineMessage({ key: 'orders.column.total', source: 'Total' }),
    chargeStatus: defineMessage({ key: 'orders.column.charge_status', source: 'Payment' }),
    fulfillmentStatus: defineMessage({
      key: 'orders.column.fulfillment_status',
      source: 'Fulfillment',
    }),
    tags: defineMessage({ key: 'orders.column.tags', source: 'Tags' }),
  },
  charge: {
    unpaid: defineMessage({ key: 'orders.charge.unpaid', source: 'Unpaid' }),
    paid: defineMessage({ key: 'orders.charge.paid', source: 'Paid' }),
    refunded: defineMessage({ key: 'orders.charge.refunded', source: 'Refunded' }),
  },
  fulfillment: {
    unfulfilled: defineMessage({ key: 'orders.fulfillment.unfulfilled', source: 'Unfulfilled' }),
    partial: defineMessage({
      key: 'orders.fulfillment.partial',
      source: 'Partially fulfilled',
    }),
    fulfilled: defineMessage({ key: 'orders.fulfillment.fulfilled', source: 'Fulfilled' }),
  },
  filters: {
    chargeStatus: defineMessage({ key: 'orders.filter.charge_status', source: 'Payment' }),
    fulfillmentStatus: defineMessage({
      key: 'orders.filter.fulfillment_status',
      source: 'Fulfillment',
    }),
    createdAt: defineMessage({ key: 'orders.filter.created_at', source: 'Date' }),
    customer: defineMessage({ key: 'orders.filter.customer', source: 'Customer' }),
    tags: defineMessage({ key: 'orders.filter.tags', source: 'Tag' }),
  },
} as const;

type OrderRow = OrderListItem & ListRow;

const CHARGE = {
  unpaid: { label: m.charge.unpaid, tone: 'warn' },
  paid: { label: m.charge.paid, tone: 'ok' },
  refunded: { label: m.charge.refunded, tone: 'neutral' },
} as const;
const FULFILLMENT = {
  unfulfilled: { label: m.fulfillment.unfulfilled, tone: 'warn' },
  partial: { label: m.fulfillment.partial, tone: 'info' },
  fulfilled: { label: m.fulfillment.fulfilled, tone: 'ok' },
} as const;

const options = (map: Record<string, { label: (typeof m.charge)['paid'] }>) =>
  Object.entries(map).map(([value, { label }]) => ({ value, label }));

/** The orders list of F25 8.3. F18 replaces the stub operation and adds bulk actions and views. */
export const sampleOrdersList: ListDefinition<OrderRow> = {
  resourceKey: 'orders',
  operation: sampleOrderList,
  title: m.title,
  resourceName: m.resource,
  countLabel: m.count,
  rowLabel: (row) => `#${row.number}`,
  rowHref: (row, base) => `${base}/orders/${row.id}`,
  defaultSort: [{ field: 'created_at', direction: 'desc' }],
  statusTabs: { field: 'charge_status' },
  metadataColumns: true,
  columns: [
    {
      key: 'number',
      label: m.columns.number,
      type: 'link',
      sortable: true,
      default: true,
      minWidth: 80,
    },
    {
      key: 'created_at',
      label: m.columns.createdAt,
      type: 'datetime',
      sortable: true,
      default: true,
    },
    { key: 'customer', label: m.columns.customer, type: 'person', default: true },
    { key: 'channel', label: m.columns.channel, type: 'channel', default: true },
    { key: 'total', label: m.columns.total, type: 'money', align: 'right', default: true },
    {
      key: 'charge_status',
      label: m.columns.chargeStatus,
      type: 'status',
      default: true,
      statuses: CHARGE,
    },
    {
      key: 'fulfillment_status',
      label: m.columns.fulfillmentStatus,
      type: 'status',
      default: true,
      statuses: FULFILLMENT,
    },
    { key: 'tags', label: m.columns.tags, type: 'tags' },
  ],
  filterFields: [
    {
      key: 'charge_status',
      label: m.filters.chargeStatus,
      editor: 'multi_select',
      options: options(CHARGE),
    },
    {
      key: 'fulfillment_status',
      label: m.filters.fulfillmentStatus,
      editor: 'multi_select',
      options: options(FULFILLMENT),
    },
    { key: 'created_at', label: m.filters.createdAt, editor: 'date_range' },
    { key: 'customer_id', label: m.filters.customer, editor: 'entity_picker' },
    { key: 'tags', label: m.filters.tags, editor: 'text', ops: ['eq'] },
  ],
  primaryAction: {
    label: m.createDraft,
    href: (base) => `${base}/draft-orders/new`,
    permission: 'draft_orders:write',
  },
  export: { entity: 'orders', permission: 'exports:run' },
  emptyState: {
    title: m.emptyTitle,
    body: m.emptyBody,
    cta: {
      label: m.createDraft,
      href: (base) => `${base}/draft-orders/new`,
      permission: 'draft_orders:write',
    },
  },
};
