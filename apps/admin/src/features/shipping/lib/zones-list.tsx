import { callOperation } from '@commerce/api-client';
import { shippingZoneDelete, shippingZoneList, shippingZoneUpdate } from '@commerce/contracts';
import type { BulkRequest, ListDefinition } from '../../../shared/list';
import {
  ChannelsCell,
  CountriesCell,
  MethodsCell,
  NameCell,
  WarehousesCell,
} from '../components/zone-cells';
import { shippingMessages as m } from './messages';
import type { ZoneRow } from './types';

const asZone = (row: unknown) => row as ZoneRow;

function idsOf(request: BulkRequest): string[] {
  return request.kind === 'ids' ? [...request.ids] : [];
}

const base = (path: string) => `${path}/settings/shipping`;

/** The zones list of F17 §12.1 on the F25.4 framework. */
export const zonesList: ListDefinition<ZoneRow> = {
  resourceKey: 'shipping_zones',
  operation: shippingZoneList,
  title: m.title,
  resourceName: m.resource,
  countLabel: m.count,
  rowLabel: (row) => row.name,
  rowHref: (row, path) => `${base(path)}/zones/${row.id}`,
  defaultSort: [{ field: 'name', direction: 'asc' }],
  columns: [
    {
      key: 'name',
      label: m.columns.name,
      type: 'custom',
      sortable: true,
      default: true,
      minWidth: 240,
      render: (row, context) => <NameCell row={asZone(row)} context={context} />,
    },
    {
      key: 'countries',
      label: m.columns.countries,
      type: 'custom',
      default: true,
      minWidth: 280,
      render: (row) => <CountriesCell row={asZone(row)} />,
    },
    {
      key: 'channel_ids',
      label: m.columns.channels,
      type: 'custom',
      default: true,
      render: (row) => <ChannelsCell row={asZone(row)} />,
    },
    {
      key: 'warehouse_ids',
      label: m.columns.warehouses,
      type: 'custom',
      default: true,
      render: (row) => <WarehousesCell row={asZone(row)} />,
    },
    {
      key: 'method_count',
      label: m.columns.methods,
      type: 'custom',
      default: true,
      render: (row) => <MethodsCell row={asZone(row)} />,
    },
    {
      key: 'updated_at',
      label: m.columns.updatedAt,
      type: 'datetime',
      sortable: true,
      default: true,
    },
  ],
  filterFields: [
    { key: 'name', label: m.filters.name, editor: 'text', ops: ['contains'] },
    { key: 'channel_id', label: m.filters.channel, editor: 'entity_picker', ops: ['eq'] },
    { key: 'country', label: m.filters.country, editor: 'text', ops: ['eq'] },
    { key: 'warehouse_id', label: m.filters.warehouse, editor: 'entity_picker', ops: ['eq'] },
    { key: 'is_default', label: m.filters.default, editor: 'boolean' },
    { key: 'is_active', label: m.filters.active, editor: 'boolean' },
  ],
  bulkActions: [
    {
      key: 'activate',
      label: m.bulk.activate,
      permission: 'shipping:write',
      idsOnly: true,
      run: async (request, { api }) => {
        await Promise.all(
          idsOf(request).map((id) =>
            callOperation(api, shippingZoneUpdate, { id, is_active: true }),
          ),
        );
        return { status: 'done' };
      },
    },
    {
      key: 'deactivate',
      label: m.bulk.deactivate,
      permission: 'shipping:write',
      idsOnly: true,
      run: async (request, { api }) => {
        await Promise.all(
          idsOf(request).map((id) =>
            callOperation(api, shippingZoneUpdate, { id, is_active: false }),
          ),
        );
        return { status: 'done' };
      },
    },
    {
      key: 'delete',
      label: m.bulk.delete,
      permission: 'shipping:delete',
      destructive: true,
      idsOnly: true,
      run: async (request, { api }) => {
        await Promise.all(
          idsOf(request).map((id) => callOperation(api, shippingZoneDelete, { id })),
        );
        return { status: 'done' };
      },
    },
  ],
  primaryAction: {
    label: m.create,
    href: (path) => `${base(path)}/zones/new`,
    permission: 'shipping:write',
  },
  emptyState: {
    title: m.emptyTitle,
    body: m.emptyBody,
    cta: {
      label: m.create,
      href: (path) => `${base(path)}/zones/new`,
      permission: 'shipping:write',
    },
  },
};
