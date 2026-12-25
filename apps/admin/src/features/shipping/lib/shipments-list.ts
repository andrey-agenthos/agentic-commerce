import {
  LABEL_STATUS_VALUES,
  shipmentList,
  TRACKING_STATUS_VALUES,
  type Shipment,
} from '@commerce/contracts';
import { createElement } from 'react';
import type { ListDefinition, ListRow } from '../../../shared/list';
import { ShipmentTracking } from '../components/shipment-cells';
import { BulkExportShipments, BulkRefreshTracking } from '../components/shipments-bulk';
import { LABEL_TONES, labelMessages } from './label-messages';
import { shipmentMessages as m } from './shipment-messages';
import { TRACKING_STATUS } from './tracking-status';

type ShipmentRow = Shipment & ListRow;
type Choice = { value: string; label: string };

/** The list with the store's carrier accounts and channels as filter choices. */
export function shipmentsListFor(choices: {
  accounts: readonly Choice[];
  channels: readonly Choice[];
}): ListDefinition<ShipmentRow> {
  const fields = [
    { key: 'carrier_account_id', label: m.filters.account, choices: choices.accounts },
    { key: 'channel_id', label: m.filters.channel, choices: choices.channels },
  ].filter((field) => field.choices.length > 0);
  return {
    ...shipmentsList,
    filterFields: [
      ...shipmentsList.filterFields,
      ...fields.map((field) => ({
        key: field.key,
        label: field.label,
        editor: 'multi_select' as const,
        options: field.choices.map((choice) => ({
          value: choice.value,
          label: field.label,
          labelText: choice.label,
        })),
      })),
    ],
  };
}

/** Orders › Shipments (F17 §12.10) over `shipment.list`; a row opens its sheet (`?item=`). */
export const shipmentsList: ListDefinition<ShipmentRow> = {
  resourceKey: 'shipments',
  operation: shipmentList,
  title: m.title,
  resourceName: m.resource,
  countLabel: m.count,
  rowLabel: (row) => row.tracking_number ?? row.id,
  rowHref: (row, base) => `${base}/shipments?item=${row.id}`,
  defaultSort: [{ field: 'created_at', direction: 'desc' }],
  statusTabs: {
    field: 'is_stuck',
    extra: [
      {
        value: 'moving',
        label: m.tabs.moving,
        chips: [
          {
            field: 'tracking_status',
            op: 'in',
            value: ['in_transit', 'out_for_delivery', 'available_for_pickup'],
          },
        ],
      },
      {
        value: 'exceptions',
        label: m.tabs.exceptions,
        chips: [{ field: 'tracking_status', op: 'in', value: ['exception'] }],
      },
      {
        value: 'stuck',
        label: m.tabs.stuck,
        chips: [{ field: 'is_stuck', op: 'eq', value: true }],
      },
      {
        value: 'delivered',
        label: m.tabs.delivered,
        chips: [{ field: 'tracking_status', op: 'in', value: ['delivered'] }],
      },
    ],
  },
  columns: [
    { key: 'order.number', label: m.columns.order, type: 'link', default: true, minWidth: 80 },
    { key: 'fulfillment.number', label: m.columns.fulfillment, type: 'text' },
    { key: 'carrier', label: m.columns.carrier, type: 'text', default: true },
    { key: 'service_name', label: m.columns.service, type: 'text', default: true },
    { key: 'tracking_number', label: m.columns.number, type: 'text', default: true },
    { key: 'parcels_count', label: m.columns.parcels, type: 'number', align: 'right' },
    {
      key: 'label_status',
      label: m.columns.label,
      type: 'status',
      default: true,
      statuses: Object.fromEntries(
        LABEL_STATUS_VALUES.map((value) => [
          value,
          { label: labelMessages.statuses[value], tone: LABEL_TONES[value] },
        ]),
      ),
    },
    {
      key: 'tracking_status',
      label: m.columns.tracking,
      type: 'custom',
      default: true,
      render: (row) => createElement(ShipmentTracking, { shipment: row as ShipmentRow }),
    },
    {
      key: 'last_update_at',
      label: m.columns.lastUpdate,
      type: 'datetime',
      sortable: true,
      default: true,
    },
    {
      key: 'estimated_delivery_on',
      label: m.columns.estimated,
      type: 'date',
      sortable: true,
      default: true,
    },
    { key: 'delivered_at', label: m.columns.delivered, type: 'datetime' },
    { key: 'cost', label: m.columns.cost, type: 'money', align: 'right', default: true },
    { key: 'is_return', label: m.columns.isReturn, type: 'boolean' },
    {
      key: 'created_at',
      label: m.columns.created,
      type: 'datetime',
      sortable: true,
      default: true,
    },
  ],
  filterFields: [
    {
      key: 'tracking_status',
      label: m.filters.tracking,
      editor: 'multi_select',
      options: TRACKING_STATUS_VALUES.map((value) => ({
        value,
        label: TRACKING_STATUS[value].label,
      })),
    },
    { key: 'is_stuck', label: m.filters.stuck, editor: 'boolean' },
    { key: 'carrier', label: m.filters.carrier, editor: 'text', ops: ['contains', 'eq'] },
    { key: 'service_code', label: m.filters.service, editor: 'text', ops: ['eq'] },
    { key: 'is_return', label: m.filters.isReturn, editor: 'boolean' },
    { key: 'created_at', label: m.filters.created, editor: 'date_range' },
    { key: 'delivered_at', label: m.filters.delivered, editor: 'date_range' },
  ],
  bulkActions: [
    {
      key: 'refresh',
      label: m.bulk.refresh,
      permission: 'orders:read',
      idsOnly: true,
      dialog: (props) => createElement(BulkRefreshTracking, props),
    },
    {
      key: 'export',
      label: m.bulk.export,
      permission: 'orders:read',
      dialog: (props) => createElement(BulkExportShipments, props),
    },
  ],
  emptyState: { title: m.emptyTitle, body: m.emptyBody },
};
