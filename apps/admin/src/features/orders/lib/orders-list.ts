import { orderList, type OrderSummary } from '@commerce/contracts';
import type { ListDefinition, ListRow } from '../../../shared/list';
import type { StatusTone } from '../../../shared/ui';
import { orderMessages as m } from '../messages';

type OrderRow = OrderSummary & ListRow;
type Label = (typeof m.status)['draft'];

const STATUS: Record<string, { label: Label; tone: StatusTone }> = {
  unconfirmed: { label: m.status.unconfirmed, tone: 'warn' },
  unfulfilled: { label: m.status.unfulfilled, tone: 'warn' },
  partially_fulfilled: { label: m.status.partially_fulfilled, tone: 'info' },
  fulfilled: { label: m.status.fulfilled, tone: 'ok' },
  partially_returned: { label: m.status.partially_returned, tone: 'info' },
  returned: { label: m.status.returned, tone: 'neutral' },
  cancelled: { label: m.status.cancelled, tone: 'neutral' },
  expired: { label: m.status.expired, tone: 'neutral' },
};
const CHARGE: Record<string, { label: Label; tone: StatusTone }> = {
  none: { label: m.charge.none, tone: 'warn' },
  partial: { label: m.charge.partial, tone: 'info' },
  full: { label: m.charge.full, tone: 'ok' },
  overcharged: { label: m.charge.overcharged, tone: 'bad' },
};
const AUTHORIZE: Record<string, { label: Label }> = {
  none: { label: m.authorize.none },
  partial: { label: m.authorize.partial },
  full: { label: m.authorize.full },
};
const SHIPMENT: Record<string, { label: Label; tone: StatusTone }> = {
  not_applicable: { label: m.shipment.not_applicable, tone: 'neutral' },
  none: { label: m.shipment.none, tone: 'warn' },
  partially_shipped: { label: m.shipment.partially_shipped, tone: 'info' },
  shipped: { label: m.shipment.shipped, tone: 'info' },
  partially_delivered: { label: m.shipment.partially_delivered, tone: 'info' },
  delivered: { label: m.shipment.delivered, tone: 'ok' },
};

export const orderStatusTones = { status: STATUS, charge: CHARGE, shipment: SHIPMENT };

const options = (map: Record<string, { label: Label }>) =>
  Object.entries(map).map(([value, { label }]) => ({ value, label }));

/** The orders list of F25 8.3 over the F18 `order.list` operation (slice F18.1). */
export const ordersList: ListDefinition<OrderRow> = {
  resourceKey: 'orders',
  operation: orderList,
  title: m.title,
  resourceName: m.resource,
  countLabel: m.count,
  rowLabel: (row) => `#${row.number ?? ''}`,
  rowHref: (row, base) => `${base}/orders/${row.id}`,
  defaultSort: [{ field: 'placed_at', direction: 'desc' }],
  statusTabs: { field: 'status' },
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
      key: 'placed_at',
      label: m.columns.placedAt,
      type: 'datetime',
      sortable: true,
      default: true,
    },
    { key: 'customer', label: m.columns.customer, type: 'person', default: true },
    { key: 'channel', label: m.columns.channel, type: 'channel', default: true },
    {
      key: 'total',
      label: m.columns.total,
      type: 'money',
      align: 'right',
      default: true,
    },
    { key: 'status', label: m.columns.status, type: 'status', default: true, statuses: STATUS },
    {
      key: 'charge_status',
      label: m.columns.chargeStatus,
      type: 'status',
      default: true,
      statuses: CHARGE,
    },
    {
      key: 'shipment_status',
      label: m.columns.shipmentStatus,
      type: 'status',
      default: true,
      statuses: SHIPMENT,
    },
    { key: 'items_quantity', label: m.columns.items, type: 'number', align: 'right' },
    { key: 'tags', label: m.columns.tags, type: 'tags' },
  ],
  filterFields: [
    { key: 'status', label: m.filters.status, editor: 'multi_select', options: options(STATUS) },
    {
      key: 'charge_status',
      label: m.filters.chargeStatus,
      editor: 'multi_select',
      options: options(CHARGE),
    },
    {
      key: 'shipment_status',
      label: m.filters.shipmentStatus,
      editor: 'multi_select',
      options: options(SHIPMENT),
    },
    {
      key: 'authorize_status',
      label: m.filters.authorizeStatus,
      editor: 'multi_select',
      options: options(AUTHORIZE),
    },
    { key: 'is_on_hold', label: m.filters.onHold, editor: 'boolean' },
    { key: 'placed_at', label: m.filters.placedAt, editor: 'date_range' },
    { key: 'customer_id', label: m.filters.customer, editor: 'entity_picker' },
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
