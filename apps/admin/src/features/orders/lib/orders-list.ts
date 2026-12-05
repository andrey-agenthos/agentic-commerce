import type { ListDefinition, ListRow } from '../../../shared/list';
import { orderListStub, type OrderListItem } from '../api/order-list';
import { orderMessages as m } from '../messages';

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
export const ordersList: ListDefinition<OrderRow> = {
  resourceKey: 'orders',
  operation: orderListStub,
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
