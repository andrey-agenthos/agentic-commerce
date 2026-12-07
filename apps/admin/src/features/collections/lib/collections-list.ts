import { collectionList, type Collection } from '@commerce/contracts';
import type { ListDefinition, ListRow } from '../../../shared/list';
import { collectionsMessages as m } from './messages';

type CollectionListRow = Collection & ListRow;

/** The collections list of F08 §12 on the F25.4 framework. */
export const collectionsList: ListDefinition<CollectionListRow> = {
  resourceKey: 'collections',
  operation: collectionList,
  title: m.title,
  resourceName: m.resource,
  countLabel: m.count,
  rowLabel: (row) => row.name,
  rowHref: (row, base) => `${base}/collections?item=${row.id}`,
  defaultSort: [{ field: 'name', direction: 'asc' }],
  columns: [
    { key: 'name', label: m.columns.name, type: 'link', sortable: true, default: true },
    {
      key: 'kind',
      label: m.columns.kind,
      type: 'status',
      default: true,
      statuses: {
        manual: { label: m.kind.manual, tone: 'neutral' },
        smart: { label: m.kind.smart, tone: 'info' },
      },
    },
    {
      key: 'product_count',
      label: m.columns.products,
      type: 'number',
      sortable: true,
      default: true,
    },
    {
      key: 'updated_at',
      label: m.columns.updatedAt,
      type: 'datetime',
      sortable: true,
      default: true,
    },
  ],
  filterFields: [{ key: 'name', label: m.filters.name, editor: 'text', ops: ['contains'] }],
  primaryAction: {
    label: m.create,
    href: (base) => `${base}/collections?item=new`,
    permission: 'collections:write',
  },
  emptyState: {
    title: m.emptyTitle,
    body: m.emptyBody,
    cta: {
      label: m.create,
      href: (base) => `${base}/collections?item=new`,
      permission: 'collections:write',
    },
  },
};
