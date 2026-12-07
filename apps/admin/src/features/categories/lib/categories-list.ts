import { categoryList, type Category } from '@commerce/contracts';
import type { ListDefinition, ListRow } from '../../../shared/list';
import { categoryMessages as m } from './messages';

type CategoryListRow = Category & ListRow;

/** The categories list of F08 §12 on the F25.4 framework; the tree editor with drag and drop is a later step. */
export const categoriesList: ListDefinition<CategoryListRow> = {
  resourceKey: 'categories',
  operation: categoryList,
  title: m.title,
  resourceName: m.resource,
  countLabel: m.count,
  rowLabel: (row) => row.name,
  rowHref: (row, base) => `${base}/categories?item=${row.id}`,
  defaultSort: [{ field: 'sort_order', direction: 'asc' }],
  columns: [
    { key: 'name', label: m.columns.name, type: 'link', sortable: true, default: true },
    { key: 'slug_path', label: m.columns.slugPath, type: 'text', default: true },
    { key: 'depth', label: m.columns.depth, type: 'number', default: true },
    { key: 'children_count', label: m.columns.children, type: 'number', default: true },
    { key: 'product_count_total', label: m.columns.products, type: 'number', default: true },
    { key: 'is_visible', label: m.columns.visible, type: 'boolean', default: true },
    { key: 'updated_at', label: m.columns.updatedAt, type: 'datetime', default: true },
  ],
  filterFields: [{ key: 'name', label: m.filters.name, editor: 'text', ops: ['contains'] }],
  primaryAction: {
    label: m.create,
    href: (base) => `${base}/categories?item=new`,
    permission: 'categories:write',
  },
  emptyState: {
    title: m.emptyTitle,
    body: m.emptyBody,
    cta: {
      label: m.create,
      href: (base) => `${base}/categories?item=new`,
      permission: 'categories:write',
    },
  },
};
