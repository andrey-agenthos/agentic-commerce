import { brandList, type Brand } from '@commerce/contracts';
import type { ListDefinition, ListRow } from '../../../shared/list';
import { brandsMessages as m } from './messages';

type BrandListRow = Brand & ListRow;

/** The brands list of F08 §12 on the F25.4 framework. */
export const brandsList: ListDefinition<BrandListRow> = {
  resourceKey: 'brands',
  operation: brandList,
  title: m.title,
  resourceName: m.resource,
  countLabel: m.count,
  rowLabel: (row) => row.name,
  rowHref: (row, base) => `${base}/brands?item=${row.id}`,
  defaultSort: [{ field: 'sort_order', direction: 'asc' }],
  columns: [
    { key: 'name', label: m.columns.name, type: 'link', sortable: true, default: true },
    { key: 'slug', label: m.columns.slug, type: 'text', default: true },
    { key: 'country_of_origin', label: m.columns.country, type: 'country', default: true },
    {
      key: 'product_count',
      label: m.columns.products,
      type: 'number',
      sortable: true,
      default: true,
    },
    { key: 'is_visible', label: m.columns.visible, type: 'boolean', default: true },
    { key: 'is_featured', label: m.columns.featured, type: 'boolean', default: true },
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
    href: (base) => `${base}/brands?item=new`,
    permission: 'brands:write',
  },
  emptyState: {
    title: m.emptyTitle,
    body: m.emptyBody,
    cta: { label: m.create, href: (base) => `${base}/brands?item=new`, permission: 'brands:write' },
  },
};
