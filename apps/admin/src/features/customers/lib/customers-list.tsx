import { callOperation } from '@commerce/api-client';
import { customerBulkDelete, customerBulkSetStatus, customerList } from '@commerce/contracts';
import {
  DateCell,
  EmailCell,
  MoneyCell,
  NameCell,
  OrdersCell,
  TagsCell,
} from '../components/customer-cells';
import type { BulkRequest, ListColumn, ListDefinition } from '../../../shared/list';
import { mapCustomerFilters } from './customer-filter';
import { customersMessages as m } from './messages';
import { type CustomerRow } from './types';

const asCustomer = (row: unknown) => row as CustomerRow;

const STATUSES = {
  active: { label: m.status.active, tone: 'ok' },
  disabled: { label: m.status.disabled, tone: 'warn' },
  deleted: { label: m.status.deleted, tone: 'bad' },
  merged: { label: m.status.merged, tone: 'neutral' },
  erased: { label: m.status.erased, tone: 'neutral' },
} as const;

const columns: readonly ListColumn[] = [
  {
    key: 'name',
    label: m.columns.name,
    type: 'custom',
    sortable: true,
    default: true,
    minWidth: 240,
    render: (row, context) => <NameCell row={asCustomer(row)} context={context} />,
  },
  {
    key: 'email',
    label: m.columns.email,
    type: 'custom',
    sortable: true,
    default: true,
    minWidth: 240,
    render: (row) => <EmailCell row={asCustomer(row)} />,
  },
  {
    key: 'default_shipping_address.city',
    label: m.columns.location,
    type: 'text',
    default: true,
  },
  {
    key: 'orders_count',
    label: m.columns.orders,
    type: 'custom',
    sortable: true,
    default: true,
    align: 'right',
    render: (row) => <OrdersCell row={asCustomer(row)} />,
  },
  {
    key: 'ltv',
    label: m.columns.ltv,
    type: 'custom',
    sortable: true,
    default: true,
    align: 'right',
    render: (row) => {
      const { ltv } = asCustomer(row).stats;
      return <MoneyCell amount={ltv.amount} currency={ltv.currency} />;
    },
  },
  {
    key: 'aov',
    label: m.columns.aov,
    type: 'custom',
    align: 'right',
    render: (row) => {
      const { aov } = asCustomer(row).stats;
      return <MoneyCell amount={aov.amount} currency={aov.currency} />;
    },
  },
  {
    key: 'last_order_at',
    label: m.columns.lastOrder,
    type: 'custom',
    sortable: true,
    default: true,
    render: (row) => <DateCell value={asCustomer(row).stats.last_order_at} />,
  },
  {
    key: 'tags',
    label: m.columns.tags,
    type: 'custom',
    render: (row) => <TagsCell row={asCustomer(row)} />,
  },
  { key: 'phone', label: m.columns.phone, type: 'text' },
  { key: 'company_name', label: m.columns.company, type: 'text' },
  { key: 'source', label: m.columns.source, type: 'text' },
  { key: 'status', label: m.columns.status, type: 'status', statuses: STATUSES },
  { key: 'created_at', label: m.columns.created, type: 'datetime', sortable: true, default: true },
  { key: 'last_login_at', label: m.columns.lastLogin, type: 'datetime', sortable: true },
];

function idsOf(request: BulkRequest): string[] {
  return request.kind === 'ids' ? [...request.ids] : [];
}

/** The customers list of F14 §12.1 on the F25.4 framework. */
export const customersList: ListDefinition<CustomerRow> = {
  resourceKey: 'customers',
  operation: customerList,
  title: m.title,
  resourceName: m.resource,
  countLabel: m.count,
  rowLabel: (row) => row.email,
  rowHref: (row, base) => `${base}/customers/${row.id}`,
  defaultSort: [{ field: 'created_at', direction: 'desc' }],
  filterMapping: (chips) => mapCustomerFilters(chips),
  columns,
  filterFields: [
    {
      key: 'status',
      label: m.filters.status,
      editor: 'multi_select',
      options: Object.entries(STATUSES).map(([value, { label }]) => ({ value, label })),
    },
    { key: 'is_guest_profile', label: m.filters.guest, editor: 'boolean' },
    { key: 'is_email_confirmed', label: m.filters.confirmed, editor: 'boolean' },
    { key: 'orders_count', label: m.filters.orders, editor: 'number_range' },
    { key: 'ltv_amount', label: m.filters.spent, editor: 'number_range' },
    { key: 'last_order_at', label: m.filters.lastOrder, editor: 'date_range' },
    { key: 'created_at', label: m.filters.created, editor: 'date_range' },
    { key: 'tags', label: m.filters.tags, editor: 'text', ops: ['eq'] },
    { key: 'country', label: m.filters.country, editor: 'text', ops: ['eq'] },
    { key: 'locale', label: m.filters.locale, editor: 'text', ops: ['eq'] },
  ],
  bulkActions: [
    {
      key: 'enable',
      label: m.bulk.enable,
      permission: 'customers:write',
      idsOnly: true,
      run: async (request, { api }) => {
        await callOperation(api, customerBulkSetStatus, { ids: idsOf(request), status: 'active' });
        return { status: 'done' };
      },
    },
    {
      key: 'disable',
      label: m.bulk.disable,
      permission: 'customers:write',
      idsOnly: true,
      run: async (request, { api }) => {
        await callOperation(api, customerBulkSetStatus, {
          ids: idsOf(request),
          status: 'disabled',
          reason: 'bulk',
        });
        return { status: 'done' };
      },
    },
    {
      key: 'delete',
      label: m.bulk.delete,
      permission: 'customers:delete',
      destructive: true,
      idsOnly: true,
      run: async (request, { api }) => {
        await callOperation(api, customerBulkDelete, { ids: idsOf(request) });
        return { status: 'done' };
      },
    },
  ],
  primaryAction: {
    label: m.create,
    href: (base) => `${base}/customers/new`,
    permission: 'customers:write',
  },
  emptyState: {
    title: m.emptyTitle,
    body: m.emptyBody,
    cta: {
      label: m.create,
      href: (base) => `${base}/customers/new`,
      permission: 'customers:write',
    },
  },
};
