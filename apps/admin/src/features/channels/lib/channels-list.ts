import { channelList, type Channel } from '@commerce/contracts';
import type { ListDefinition, ListRow } from '../../../shared/list';
import { channelMessages as m } from './messages';

type ChannelRow = Channel & ListRow;

const STATUS = {
  active: { label: m.status.active, tone: 'ok' },
  inactive: { label: m.status.inactive, tone: 'neutral' },
  deleting: { label: m.status.deleting, tone: 'warn' },
} as const;

const options = (map: Record<string, { label: (typeof m.status)['active'] }>) =>
  Object.entries(map).map(([value, { label }]) => ({ value, label }));

/** The channels list of F05 §12.8 on the F25.4 framework. Drag ordering and readiness come with later slices. */
export const channelsList: ListDefinition<ChannelRow> = {
  resourceKey: 'channels',
  operation: channelList,
  title: m.title,
  resourceName: m.resource,
  countLabel: m.count,
  rowLabel: (row) => row.name,
  rowHref: (row, base) => `${base}/settings/channels/${row.id}`,
  defaultSort: [{ field: 'sort_order', direction: 'asc' }],
  statusTabs: { field: 'status' },
  columns: [
    { key: 'name', label: m.columns.name, type: 'link', sortable: true, default: true },
    { key: 'slug', label: m.columns.slug, type: 'text', default: true },
    { key: 'code', label: m.columns.code, type: 'text', default: true },
    { key: 'currency_code', label: m.columns.currency, type: 'text', default: true },
    { key: 'locales', label: m.columns.locales, type: 'tags', default: true },
    { key: 'status', label: m.columns.status, type: 'status', default: true, statuses: STATUS },
    { key: 'is_default', label: m.columns.isDefault, type: 'boolean', default: true },
    { key: 'updated_at', label: m.columns.updatedAt, type: 'datetime', default: true },
  ],
  filterFields: [
    { key: 'status', label: m.filters.status, editor: 'multi_select', options: options(STATUS) },
    {
      key: 'channel_type',
      label: m.filters.type,
      editor: 'multi_select',
      options: Object.entries(m.types).map(([value, label]) => ({ value, label })),
    },
    { key: 'currency_code', label: m.filters.currency, editor: 'text', ops: ['eq'] },
  ],
  primaryAction: {
    label: m.create,
    href: (base) => `${base}/settings/channels/new`,
    permission: 'channels:write',
  },
  emptyState: {
    title: m.emptyTitle,
    body: m.emptyBody,
    cta: {
      label: m.create,
      href: (base) => `${base}/settings/channels/new`,
      permission: 'channels:write',
    },
  },
};
