import { createElement } from 'react';
import { callOperation, type ApiClientOptions } from '@commerce/api-client';
import {
  promotionBulkArchive,
  promotionBulkDelete,
  promotionBulkEnd,
  promotionBulkPause,
  promotionList,
} from '@commerce/contracts';
import type { BulkRequest, ListDefinition } from '../../../shared/list';
import { TypeCell } from '../components/type-cell';
import { discountsMessages as m } from './messages';
import { simulatorMessages } from './simulator-messages';

export type PromotionRow = {
  id: string;
  name: string;
  type: string;
  status: string;
  priority: number;
  starts_at: string | null;
  ends_at: string | null;
  redemption_count: number;
  [key: string]: unknown;
};

const idsOf = (request: BulkRequest): string[] => (request.kind === 'ids' ? [...request.ids] : []);
const bulk =
  (operation: typeof promotionBulkPause) =>
  async (request: BulkRequest, context: { api: ApiClientOptions }) => {
    await callOperation(context.api, operation, { ids: idsOf(request) });
    return { status: 'done' } as const;
  };

const STATUSES = {
  draft: { label: m.statuses.draft, tone: 'neutral' },
  scheduled: { label: m.statuses.scheduled, tone: 'info' },
  active: { label: m.statuses.active, tone: 'ok' },
  paused: { label: m.statuses.paused, tone: 'warn' },
  ended: { label: m.statuses.ended, tone: 'neutral' },
  archived: { label: m.statuses.archived, tone: 'neutral' },
} as const;

const statusOptions = Object.entries(m.statuses).map(([value, label]) => ({ value, label }));
const typeOptions = Object.entries(m.types).map(([value, label]) => ({ value, label }));

/** The promotions list of F13 §12.1 on the F25.4 framework. */
export const promotionsList: ListDefinition<PromotionRow> = {
  resourceKey: 'promotions',
  operation: promotionList,
  title: m.title,
  resourceName: m.resource,
  countLabel: m.count,
  rowLabel: (row) => row.name,
  rowHref: (row, base) => `${base}/promotions/${row.id}`,
  defaultSort: [{ field: 'priority', direction: 'desc' }],
  statusTabs: { field: 'status' },
  columns: [
    { key: 'name', label: m.columns.name, type: 'link', sortable: true, default: true },
    {
      key: 'type',
      label: m.columns.type,
      type: 'custom',
      default: true,
      render: (row) => createElement(TypeCell, { type: String(row.type) }),
    },
    { key: 'status', label: m.columns.status, type: 'status', statuses: STATUSES, default: true },
    { key: 'priority', label: m.columns.priority, type: 'number', sortable: true, default: true },
    {
      key: 'starts_at',
      label: m.columns.startsAt,
      type: 'datetime',
      sortable: true,
      default: true,
    },
    { key: 'ends_at', label: m.columns.endsAt, type: 'datetime', sortable: true, default: true },
    {
      key: 'redemption_count',
      label: m.columns.redemptions,
      type: 'number',
      sortable: true,
      default: true,
    },
  ],
  filterFields: [
    { key: 'name', label: m.filters.name, editor: 'text', ops: ['contains'] },
    { key: 'status', label: m.filters.status, editor: 'multi_select', options: statusOptions },
    { key: 'type', label: m.filters.type, editor: 'multi_select', options: typeOptions },
  ],
  bulkActions: [
    {
      key: 'pause',
      label: m.bulk.pause,
      permission: 'discounts:publish',
      idsOnly: true,
      run: bulk(promotionBulkPause),
    },
    {
      key: 'end',
      label: m.bulk.end,
      permission: 'discounts:publish',
      destructive: true,
      idsOnly: true,
      run: bulk(promotionBulkEnd),
    },
    {
      key: 'archive',
      label: m.bulk.archive,
      permission: 'discounts:write',
      idsOnly: true,
      run: bulk(promotionBulkArchive),
    },
    {
      key: 'delete',
      label: m.bulk.delete,
      permission: 'discounts:delete',
      destructive: true,
      idsOnly: true,
      run: bulk(promotionBulkDelete),
    },
  ],
  primaryAction: {
    label: m.create,
    href: (base) => `${base}/promotions/new`,
    permission: 'discounts:write',
  },
  secondaryActions: [
    {
      label: simulatorMessages.open,
      href: (base) => `${base}/promotions/simulator`,
      permission: 'discounts:read',
    },
  ],
  emptyState: {
    title: m.emptyTitle,
    body: m.emptyBody,
    cta: {
      label: m.create,
      href: (base) => `${base}/promotions/new`,
      permission: 'discounts:write',
    },
  },
};
