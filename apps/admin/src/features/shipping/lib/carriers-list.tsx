import { carrierAccountList, type CarrierAccount } from '@commerce/contracts';
import type { ListDefinition } from '../../../shared/list';
import { CapabilitiesCell, ServicesCell } from '../components/carrier-cells';
import { carrierMessages as m } from './carrier-messages';

const asAccount = (row: unknown) => row as CarrierAccount;

/** The carrier accounts list of F17 §12.5 on the F25.4 framework. */
export const carriersList: ListDefinition<CarrierAccount> = {
  resourceKey: 'carrier_accounts',
  operation: carrierAccountList,
  title: m.title,
  resourceName: m.resource,
  countLabel: m.count,
  rowLabel: (row) => row.name,
  rowHref: (row, path) => `${path}/settings/shipping/carriers/${row.id}`,
  defaultSort: [{ field: 'name', direction: 'asc' }],
  columns: [
    {
      key: 'name',
      label: m.columns.name,
      type: 'link',
      sortable: true,
      default: true,
      minWidth: 220,
    },
    { key: 'carrier', label: m.columns.carrier, type: 'text', default: true },
    {
      key: 'mode',
      label: m.columns.mode,
      type: 'status',
      default: true,
      statuses: {
        test: { label: m.modes.test, tone: 'warn' },
        live: { label: m.modes.live, tone: 'neutral' },
      },
    },
    {
      key: 'services',
      label: m.columns.services,
      type: 'custom',
      default: true,
      render: (row) => <ServicesCell row={asAccount(row)} />,
    },
    {
      key: 'capabilities',
      label: m.columns.capabilities,
      type: 'custom',
      default: true,
      minWidth: 220,
      render: (row) => <CapabilitiesCell row={asAccount(row)} />,
    },
    {
      key: 'health_status',
      label: m.columns.health,
      type: 'status',
      default: true,
      statuses: {
        unknown: { label: m.health.unknown, tone: 'neutral' },
        ok: { label: m.health.ok, tone: 'ok' },
        degraded: { label: m.health.degraded, tone: 'warn' },
        failing: { label: m.health.failing, tone: 'bad' },
      },
    },
    {
      key: 'method_count',
      label: m.columns.methods,
      type: 'number',
      default: true,
      align: 'right',
    },
  ],
  filterFields: [
    { key: 'carrier', label: m.filters.carrier, editor: 'text', ops: ['eq'] },
    { key: 'is_active', label: m.filters.active, editor: 'boolean' },
  ],
  emptyState: { title: m.emptyTitle, body: m.emptyBody },
};
