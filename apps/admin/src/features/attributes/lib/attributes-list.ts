import { callOperation } from '@commerce/api-client';
import { attributeBulkDelete, attributeList, type Attribute } from '@commerce/contracts';
import type { ListDefinition, ListRow } from '../../../shared/list';
import { INPUT_TYPE_GROUPS } from './input-types';
import { attributesMessages as m } from './messages';

export type AttributeListRow = Attribute & ListRow;

const inputTypeOptions = INPUT_TYPE_GROUPS.flatMap((group) =>
  group.types.map((type) => ({ value: type, label: m.types[type] })),
);

/** The attribute list of F06 §12.1 on the F25.4 framework. */
export const attributesList: ListDefinition<AttributeListRow> = {
  resourceKey: 'attributes',
  operation: attributeList,
  title: m.title,
  resourceName: m.resource,
  countLabel: m.count,
  rowLabel: (row) => row.name,
  rowHref: (row, base) => `${base}/attributes/${row.id}`,
  defaultSort: [{ field: 'name', direction: 'asc' }],
  statusTabs: { field: 'attribute_type' },
  columns: [
    { key: 'name', label: m.columns.name, type: 'link', sortable: true, default: true },
    { key: 'slug', label: m.filters.slug, type: 'text', default: true },
    { key: 'input_type', label: m.columns.inputType, type: 'text', sortable: true, default: true },
    { key: 'attribute_type', label: m.columns.usedFor, type: 'text', default: true },
    { key: 'value_count', label: m.columns.values, type: 'number', default: true },
    { key: 'assigned_type_count', label: m.columns.types, type: 'number', default: true },
    {
      key: 'usage_count',
      label: m.columns.usedBy,
      type: 'number',
      sortable: true,
      default: true,
    },
    { key: 'visible_in_storefront', label: m.columns.visible, type: 'boolean', default: true },
    {
      key: 'filterable_in_storefront',
      label: m.columns.filterable,
      type: 'boolean',
      default: true,
    },
    { key: 'value_required', label: m.columns.required, type: 'boolean', default: true },
    { key: 'is_unique', label: m.columns.unique, type: 'boolean' },
    { key: 'storefront_search_weight', label: m.columns.searchWeight, type: 'text' },
    { key: 'external_reference', label: m.columns.externalReference, type: 'text' },
    { key: 'updated_at', label: m.columns.updatedAt, type: 'datetime', sortable: true },
  ],
  filterFields: [
    { key: 'name', label: m.filters.name, editor: 'text', ops: ['contains'] },
    { key: 'slug', label: m.filters.slug, editor: 'text', ops: ['contains', 'eq'] },
    {
      key: 'attribute_type',
      label: m.filters.usedFor,
      editor: 'multi_select',
      options: [
        { value: 'product_type', label: m.usedFor.product_type },
        { value: 'page_type', label: m.usedFor.page_type },
        { value: 'customer_type', label: m.usedFor.customer_type },
      ],
    },
    {
      key: 'input_type',
      label: m.filters.inputType,
      editor: 'multi_select',
      options: inputTypeOptions,
    },
    { key: 'value_required', label: m.filters.required, editor: 'boolean' },
    { key: 'visible_in_storefront', label: m.filters.visible, editor: 'boolean' },
    { key: 'filterable_in_storefront', label: m.filters.filterable, editor: 'boolean' },
    { key: 'filterable_in_dashboard', label: m.filters.filterableDashboard, editor: 'boolean' },
    { key: 'usage_count', label: m.filters.usage, editor: 'number_range' },
  ],
  bulkActions: [
    {
      key: 'delete',
      label: m.bulk.delete,
      permission: 'attributes:delete',
      destructive: true,
      idsOnly: true,
      run: async (request, { api }) => {
        await callOperation(api, attributeBulkDelete, {
          ids: request.kind === 'ids' ? [...request.ids] : [],
          confirm: true,
        });
        return { status: 'done' };
      },
    },
  ],
  primaryAction: {
    label: m.create,
    href: (base) => `${base}/attributes/new`,
    permission: 'attributes:write',
  },
  secondaryActions: [
    {
      label: m.manageGroups,
      href: (base) => `${base}/attributes/groups`,
      permission: 'attributes:read',
    },
  ],
  emptyState: {
    title: m.emptyTitle,
    body: m.emptyBody,
    cta: {
      label: m.create,
      href: (base) => `${base}/attributes/new`,
      permission: 'attributes:write',
    },
  },
};
