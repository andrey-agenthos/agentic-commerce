import { tagList, type Tag } from '@commerce/contracts';
import type { ListDefinition, ListRow } from '../../../shared/list';
import { tagsMessages as m } from './messages';

type TagListRow = Tag & ListRow;

/** The tags screen of F08 §12 on the F25.4 framework. */
export const tagsList: ListDefinition<TagListRow> = {
  resourceKey: 'tags',
  operation: tagList,
  title: m.title,
  resourceName: m.resource,
  countLabel: m.count,
  rowLabel: (row) => row.name,
  rowHref: (row, base) => `${base}/tags?item=${row.id}`,
  defaultSort: [{ field: 'name', direction: 'asc' }],
  columns: [
    { key: 'name', label: m.columns.name, type: 'link', sortable: true, default: true },
    { key: 'slug', label: m.columns.slug, type: 'text', default: true },
    { key: 'is_public', label: m.columns.public, type: 'boolean', default: true },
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
    href: (base) => `${base}/tags?item=new`,
    permission: 'tags:write',
  },
  emptyState: {
    title: m.emptyTitle,
    body: m.emptyBody,
    cta: { label: m.create, href: (base) => `${base}/tags?item=new`, permission: 'tags:write' },
  },
};
