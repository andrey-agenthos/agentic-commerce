import { productList } from '../api/catalog-contracts';
import {
  AvailabilityCell,
  NameCell,
  PriceCell,
  ProductTypeCell,
  PurgeInCell,
  RatingCell,
  StockCell,
} from '../components/product-cells';
import { AdjustPricesDialog } from '../components/bulk/adjust-prices-dialog';
import {
  DeleteDialog,
  DuplicateDialog,
  PurgeDialog,
  RestoreDialog,
} from '../components/bulk/delete-dialogs';
import { PublishDialog, UnpublishDialog } from '../components/bulk/publish-dialogs';
import { StatusDialog } from '../components/bulk/status-dialog';
import type { ListColumn, ListDefinition, ListRow } from '../../../shared/list';
import { mapProductFilters } from './catalog-filter';
import { productMessages as m } from './messages';
import type { ProductRow } from './types';

const STATUS = {
  draft: { label: m.status.draft, tone: 'neutral' },
  active: { label: m.status.active, tone: 'ok' },
  archived: { label: m.status.archived, tone: 'warn' },
} as const;

const options = (map: Record<string, { label: (typeof m.status)['draft'] }>) =>
  Object.entries(map).map(([value, { label }]) => ({ value, label }));
const labelled = (map: Record<string, (typeof m.status)['draft']>) =>
  Object.entries(map).map(([value, label]) => ({ value, label }));

const asProduct = (row: ListRow) => row as ProductRow;

const nameColumn: ListColumn = {
  key: 'name',
  label: m.columns.name,
  type: 'custom',
  sortable: true,
  default: true,
  minWidth: 280,
  render: (row, context) => <NameCell row={asProduct(row)} context={context} />,
};

const columns: readonly ListColumn[] = [
  nameColumn,
  {
    key: 'status',
    label: m.columns.status,
    type: 'status',
    sortable: true,
    default: true,
    statuses: STATUS,
  },
  {
    key: 'availability',
    label: m.columns.availability,
    type: 'custom',
    default: true,
    render: (row, context) => <AvailabilityCell row={asProduct(row)} context={context} />,
  },
  {
    key: 'price',
    label: m.columns.price,
    type: 'custom',
    sortable: true,
    default: true,
    render: (row, context) => <PriceCell row={asProduct(row)} context={context} />,
  },
  {
    key: 'variants_count',
    label: m.columns.variants,
    type: 'number',
    sortable: true,
    default: true,
    align: 'right',
  },
  {
    key: 'stock',
    label: m.columns.stock,
    type: 'custom',
    default: true,
    render: () => <StockCell />,
  },
  {
    key: 'product_type',
    label: m.columns.productType,
    type: 'custom',
    sortable: true,
    default: true,
    render: (row) => <ProductTypeCell row={asProduct(row)} />,
  },
  { key: 'primary_category', label: m.columns.category, type: 'text' },
  { key: 'brand', label: m.columns.brand, type: 'text', sortable: true },
  { key: 'default_sku', label: m.columns.sku, type: 'text' },
  {
    key: 'rating',
    label: m.columns.rating,
    type: 'custom',
    sortable: true,
    render: (row) => <RatingCell row={asProduct(row)} />,
  },
  { key: 'created_at', label: m.columns.created, type: 'date', sortable: true },
  { key: 'updated_at', label: m.columns.updated, type: 'datetime', sortable: true, default: true },
];

const filterFields = [
  { key: 'status', label: m.filters.status, editor: 'multi_select', options: options(STATUS) },
  { key: 'product_type', label: m.filters.productType, editor: 'entity_picker' },
  {
    key: 'kind',
    label: m.filters.kind,
    editor: 'multi_select',
    options: labelled(m.kind),
  },
  { key: 'brand', label: m.filters.brand, editor: 'entity_picker' },
  { key: 'catalog.categories', label: m.filters.category, editor: 'entity_picker' },
  {
    key: 'catalog.availability',
    label: m.filters.availability,
    editor: 'multi_select',
    options: labelled(m.availabilityStates),
  },
  { key: 'catalog.price', label: m.filters.price, editor: 'number_range' },
  { key: 'catalog.on_sale', label: m.filters.onSale, editor: 'boolean' },
  {
    key: 'catalog.missing',
    label: m.filters.missing,
    editor: 'multi_select',
    options: labelled(m.missingValues),
  },
  { key: 'created_at', label: m.filters.created, editor: 'date_range' },
  { key: 'updated_at', label: m.filters.updated, editor: 'date_range' },
] as const;

/** The product list of F07 §12.1 on the F25 list framework. */
export const productsList: ListDefinition<ProductRow> = {
  resourceKey: 'products',
  operation: productList,
  title: m.title,
  resourceName: m.resource,
  countLabel: m.count,
  rowLabel: (row) => row.name,
  rowHref: (row, base) => `${base}/products/${row.id}`,
  defaultSort: [{ field: 'updated_at', direction: 'desc' }],
  statusTabs: {
    field: 'status',
    extra: [
      {
        value: 'missing',
        label: m.tabs.missing,
        chips: [{ field: 'missing_required_count', op: 'gt', value: 0 }],
      },
    ],
  },
  filterMapping: mapProductFilters,
  columns,
  filterFields,
  bulkActions: [
    {
      key: 'publish',
      label: m.bulk.publish,
      permission: 'products:publish',
      idsOnly: true,
      dialog: (props) => <PublishDialog {...props} />,
    },
    {
      key: 'unpublish',
      label: m.bulk.unpublish,
      permission: 'products:publish',
      idsOnly: true,
      dialog: (props) => <UnpublishDialog {...props} />,
    },
    {
      key: 'set_status',
      label: m.bulk.setStatus,
      permission: 'products:write',
      dialog: (props) => <StatusDialog {...props} />,
    },
    {
      key: 'adjust_prices',
      label: m.bulk.adjustPrices,
      permission: 'products:write',
      dialog: (props) => <AdjustPricesDialog {...props} />,
    },
    {
      key: 'duplicate',
      label: m.bulk.duplicate,
      permission: 'products:write',
      idsOnly: true,
      dialog: (props) => <DuplicateDialog {...props} />,
    },
    {
      key: 'delete',
      label: m.bulk.delete,
      permission: 'products:delete',
      destructive: true,
      idsOnly: true,
      dialog: (props) => <DeleteDialog {...props} />,
    },
  ],
  primaryAction: {
    label: m.create,
    href: (base) => `${base}/products/new`,
    permission: 'products:write',
  },
  secondaryActions: [
    { label: m.trash, href: (base) => `${base}/products/trash`, permission: 'products:delete' },
  ],
  emptyState: {
    title: m.emptyTitle,
    body: m.emptyBody,
    cta: {
      label: m.create,
      href: (base) => `${base}/products/new`,
      permission: 'products:write',
    },
  },
};

/** The Trash view: the same operation with `include_deleted`, restore and permanent delete. */
export const productsTrashList: ListDefinition<ProductRow> = {
  resourceKey: 'products_trash',
  operation: productList,
  title: m.trashPage.title,
  resourceName: m.resource,
  countLabel: m.count,
  rowLabel: (row) => row.name,
  rowHref: (row, base) => `${base}/products/${row.id}`,
  defaultSort: [{ field: 'updated_at', direction: 'desc' }],
  fixedInput: { include_deleted: true },
  columns: [
    { ...nameColumn, sortable: false },
    { key: 'deleted_at', label: m.columns.deletedAt, type: 'datetime', default: true },
    {
      key: 'purge_after',
      label: m.columns.purgeIn,
      type: 'custom',
      default: true,
      render: (row, context) => <PurgeInCell row={asProduct(row)} context={context} />,
    },
  ],
  filterFields: [],
  bulkActions: [
    {
      key: 'restore',
      label: m.bulk.restore,
      permission: 'products:delete',
      idsOnly: true,
      dialog: (props) => <RestoreDialog {...props} />,
    },
    {
      key: 'purge',
      label: m.bulk.purge,
      permission: 'products:delete',
      destructive: true,
      idsOnly: true,
      dialog: (props) => <PurgeDialog {...props} />,
    },
  ],
  emptyState: { title: m.trashPage.emptyTitle, body: m.trashPage.emptyBody },
};
