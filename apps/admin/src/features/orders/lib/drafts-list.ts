import { draftOrderList, type DraftOrderSummary } from '@commerce/contracts';
import type { ListDefinition, ListRow } from '../../../shared/list';
import { draftMessages as m } from './draft-messages';

type DraftRow = DraftOrderSummary & ListRow;

/** The draft orders list of §12.6 over `draft_order.list` (slice F18.4, dashboard part). */
export const draftsList: ListDefinition<DraftRow> = {
  resourceKey: 'draft_orders',
  operation: draftOrderList,
  title: m.title,
  resourceName: m.resource,
  countLabel: m.count,
  rowLabel: (row) => row.draft_number ?? row.id,
  rowHref: (row, base) => `${base}/draft-orders/${row.id}`,
  columns: [
    { key: 'draft_number', label: m.columns.number, type: 'link', default: true, minWidth: 80 },
    { key: 'created_at', label: m.columns.created, type: 'datetime', default: true },
    { key: 'customer', label: m.columns.customer, type: 'person', default: true },
    { key: 'channel', label: m.columns.channel, type: 'channel', default: true },
    { key: 'total', label: m.columns.total, type: 'money', align: 'right', default: true },
    { key: 'draft_expires_at', label: m.columns.expires, type: 'datetime', default: true },
  ],
  filterFields: [],
  primaryAction: {
    label: m.create,
    href: (base) => `${base}/draft-orders/new`,
    permission: 'draft_orders:write',
  },
  emptyState: {
    title: m.emptyTitle,
    body: m.emptyBody,
    cta: {
      label: m.create,
      href: (base) => `${base}/draft-orders/new`,
      permission: 'draft_orders:write',
    },
  },
};
