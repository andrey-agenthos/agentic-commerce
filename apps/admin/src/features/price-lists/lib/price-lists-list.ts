import { callOperation, type ApiClientOptions } from '@commerce/api-client';
import {
  priceListActivate,
  priceListArchive,
  priceListDeactivate,
  priceListDelete,
  priceListList,
} from '@commerce/contracts';
import type { BulkRequest, ListDefinition } from '../../../shared/list';
import { channelPricingMessages } from './channel-pricing-messages';
import { priceListMessages as m } from './messages';

export type PriceListRow = {
  id: string;
  name: string;
  code: string;
  currency: string;
  type: string;
  priority: number;
  entry_count: number;
  effective_state: string;
  valid_from: string | null;
  valid_until: string | null;
  [key: string]: unknown;
};

const idsOf = (request: BulkRequest): string[] => (request.kind === 'ids' ? [...request.ids] : []);
/** The list operations take one id; a bulk action runs them one after the other. */
const each =
  (operation: typeof priceListActivate | typeof priceListDelete) =>
  async (request: BulkRequest, context: { api: ApiClientOptions }) => {
    for (const id of idsOf(request)) await callOperation(context.api, operation, { id });
    return { status: 'done' } as const;
  };

export const PRICE_LIST_STATES = {
  draft: { label: m.states.draft, tone: 'neutral' },
  scheduled: { label: m.states.scheduled, tone: 'info' },
  live: { label: m.states.live, tone: 'ok' },
  ended: { label: m.states.ended, tone: 'neutral' },
  archived: { label: m.states.archived, tone: 'neutral' },
} as const;

const stateOptions = Object.entries(m.states).map(([value, label]) => ({ value, label }));
const typeOptions = Object.entries(m.types).map(([value, label]) => ({ value, label }));

/** The price lists list of F12 §12.8 on the F25.4 framework. */
export const priceListsList: ListDefinition<PriceListRow> = {
  resourceKey: 'price_lists',
  operation: priceListList,
  title: m.title,
  resourceName: m.resource,
  countLabel: m.count,
  rowLabel: (row) => row.name,
  rowHref: (row, base) => `${base}/price-lists/${row.id}`,
  defaultSort: [{ field: 'priority', direction: 'desc' }],
  statusTabs: { field: 'effective_state' },
  columns: [
    { key: 'name', label: m.columns.name, type: 'link', sortable: true, default: true },
    { key: 'code', label: m.columns.code, type: 'text', default: true },
    { key: 'currency', label: m.columns.currency, type: 'text', default: true },
    {
      key: 'type',
      label: m.columns.type,
      type: 'status',
      default: true,
      statuses: {
        override: { label: m.types.override, tone: 'neutral' },
        percent_adjust: { label: m.types.percent_adjust, tone: 'neutral' },
      },
    },
    { key: 'priority', label: m.columns.priority, type: 'number', sortable: true, default: true },
    { key: 'entry_count', label: m.columns.entries, type: 'number', default: true },
    {
      key: 'effective_state',
      label: m.columns.state,
      type: 'status',
      statuses: PRICE_LIST_STATES,
      default: true,
    },
    {
      key: 'valid_from',
      label: m.columns.validFrom,
      type: 'datetime',
      sortable: true,
      default: true,
    },
    { key: 'valid_until', label: m.columns.validUntil, type: 'datetime', default: true },
    {
      key: 'promotion_policy',
      label: m.columns.promotions,
      type: 'status',
      statuses: {
        exclusive: { label: m.policies.exclusive, tone: 'neutral' },
        stack: { label: m.policies.stack, tone: 'neutral' },
        best_of: { label: m.policies.best_of, tone: 'neutral' },
      },
    },
    { key: 'updated_at', label: m.columns.updated, type: 'datetime', sortable: true },
  ],
  filterFields: [
    { key: 'name', label: m.filters.name, editor: 'text', ops: ['contains'] },
    {
      key: 'effective_state',
      label: m.filters.state,
      editor: 'multi_select',
      options: stateOptions,
    },
    { key: 'type', label: m.filters.type, editor: 'multi_select', options: typeOptions },
    { key: 'currency', label: m.filters.currency, editor: 'text', ops: ['eq'] },
  ],
  bulkActions: [
    {
      key: 'activate',
      label: m.bulk.activate,
      permission: 'price_lists:write',
      idsOnly: true,
      run: each(priceListActivate),
    },
    {
      key: 'deactivate',
      label: m.bulk.deactivate,
      permission: 'price_lists:write',
      idsOnly: true,
      run: each(priceListDeactivate),
    },
    {
      key: 'archive',
      label: m.bulk.archive,
      permission: 'price_lists:write',
      idsOnly: true,
      run: each(priceListArchive),
    },
    {
      key: 'delete',
      label: m.bulk.delete,
      permission: 'price_lists:delete',
      destructive: true,
      idsOnly: true,
      run: each(priceListDelete),
    },
  ],
  primaryAction: {
    label: m.create,
    href: (base) => `${base}/price-lists/new`,
    permission: 'price_lists:write',
  },
  // F12 §12.10: Channel pricing is the sibling page of the price lists.
  secondaryActions: [
    {
      label: channelPricingMessages.title,
      href: (base) => `${base}/price-lists/channel-pricing`,
      permission: 'price_lists:read',
    },
  ],
  emptyState: {
    title: m.emptyTitle,
    body: m.emptyBody,
    cta: {
      label: m.create,
      href: (base) => `${base}/price-lists/new`,
      permission: 'price_lists:write',
    },
  },
};
