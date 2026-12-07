import { callOperation } from '@commerce/api-client';
import { productTypeBulkDelete, productTypeList, type ProductType } from '@commerce/contracts';
import type { ListDefinition, ListRow } from '../../../shared/list';
import {
  AttributesCell,
  NameCell,
  ProductsCell,
  ShippingCell,
  TaxClassCell,
  VariantsCell,
} from '../components/type-cells';
import { productTypesMessages as m } from './messages';

export type ProductTypeRow = ProductType & ListRow;
const asType = (row: ListRow) => row as ProductTypeRow;

const KIND_STATUSES = {
  standard: { label: m.kinds.standard, tone: 'neutral' },
  gift_card: { label: m.kinds.gift_card, tone: 'info' },
  bundle: { label: m.kinds.bundle, tone: 'neutral' },
  digital: { label: m.kinds.digital, tone: 'neutral' },
  service: { label: m.kinds.service, tone: 'neutral' },
} as const;

/** The product type list of F06 §12.5 on the F25.4 framework. */
export const productTypesList: ListDefinition<ProductTypeRow> = {
  resourceKey: 'product_types',
  operation: productTypeList,
  title: m.title,
  resourceName: m.resource,
  countLabel: m.count,
  rowLabel: (row) => row.name,
  rowHref: (row, base) => `${base}/product-types/${row.id}`,
  defaultSort: [{ field: 'name', direction: 'asc' }],
  columns: [
    {
      key: 'name',
      label: m.columns.name,
      type: 'custom',
      sortable: true,
      default: true,
      minWidth: 240,
      render: (row, context) => <NameCell row={asType(row)} context={context} />,
    },
    {
      key: 'kind',
      label: m.columns.kind,
      type: 'status',
      default: true,
      statuses: KIND_STATUSES,
    },
    {
      key: 'variants',
      label: m.columns.variants,
      type: 'custom',
      default: true,
      render: (row) => <VariantsCell row={asType(row)} />,
    },
    {
      key: 'attributes',
      label: m.columns.attributes,
      type: 'custom',
      default: true,
      render: (row) => <AttributesCell row={asType(row)} />,
    },
    {
      key: 'is_shipping_required',
      label: m.columns.shipping,
      type: 'custom',
      default: true,
      render: (row) => <ShippingCell row={asType(row)} />,
    },
    {
      key: 'tax_class',
      label: m.columns.taxClass,
      type: 'custom',
      default: true,
      render: (row) => <TaxClassCell row={asType(row)} />,
    },
    {
      key: 'product_count',
      label: m.columns.products,
      type: 'custom',
      sortable: true,
      default: true,
      align: 'right',
      render: (row, context) => <ProductsCell row={asType(row)} context={context} />,
    },
    { key: 'updated_at', label: m.columns.updated, type: 'datetime', sortable: true },
  ],
  filterFields: [
    { key: 'name', label: m.filters.name, editor: 'text', ops: ['contains'] },
    {
      key: 'kind',
      label: m.filters.kind,
      editor: 'multi_select',
      options: Object.entries(KIND_STATUSES).map(([value, { label }]) => ({ value, label })),
    },
    { key: 'has_variants', label: m.filters.hasVariants, editor: 'boolean' },
    { key: 'is_shipping_required', label: m.filters.shipping, editor: 'boolean' },
    { key: 'tax_class_id', label: m.filters.taxClass, editor: 'entity_picker' },
  ],
  bulkActions: [
    {
      key: 'delete',
      label: m.bulkDelete,
      permission: 'product_types:delete',
      destructive: true,
      idsOnly: true,
      run: async (request, { api }) => {
        // Types that still have products come back as `blocked` and stay in the list (§12.5).
        await callOperation(api, productTypeBulkDelete, {
          ids: request.kind === 'ids' ? [...request.ids] : [],
        });
        return { status: 'done' };
      },
    },
  ],
  primaryAction: {
    label: m.create,
    href: (base) => `${base}/product-types/new`,
    permission: 'product_types:write',
  },
  secondaryActions: [
    {
      label: m.fromTemplate,
      href: (base) => `${base}/product-types/new?template=pick`,
      permission: 'product_types:write',
    },
  ],
  emptyState: {
    title: m.emptyTitle,
    body: m.emptyBody,
    cta: {
      label: m.create,
      href: (base) => `${base}/product-types/new`,
      permission: 'product_types:write',
    },
  },
};
