import { callOperation, type ApiClientOptions } from '@commerce/api-client';
import {
  voucherArchive,
  voucherEnd,
  voucherList,
  voucherPause,
  voucherResume,
} from '@commerce/contracts';
import { createElement } from 'react';
import type { BulkRequest, ListDefinition } from '../../../shared/list';
import { VoucherCodeCell, VoucherLabelCell, VoucherUsageCell } from '../components/voucher-cells';
import { discountsMessages } from './messages';
import { voucherMessages as m } from './voucher-messages';

export type VoucherRow = {
  id: string;
  name: string;
  type: string;
  status: string;
  code: string | null;
  codes_count: number;
  usage_count: number;
  usage_limit: number | null;
  source: string;
  [key: string]: unknown;
};

const idsOf = (request: BulkRequest): string[] => (request.kind === 'ids' ? [...request.ids] : []);
/** There are no bulk voucher operations; the selection (≤ 100) runs one transition per voucher. */
const each =
  (operation: typeof voucherPause) =>
  async (request: BulkRequest, context: { api: ApiClientOptions }) => {
    for (const id of idsOf(request)) {
      try {
        await callOperation(context.api, operation, { id });
      } catch {
        // A voucher in the wrong state keeps its state; the others still move (F25 bulk rules).
      }
    }
    return { status: 'done' } as const;
  };

const STATUSES = {
  draft: { label: discountsMessages.statuses.draft, tone: 'neutral' },
  scheduled: { label: discountsMessages.statuses.scheduled, tone: 'info' },
  active: { label: discountsMessages.statuses.active, tone: 'ok' },
  paused: { label: discountsMessages.statuses.paused, tone: 'warn' },
  ended: { label: discountsMessages.statuses.ended, tone: 'neutral' },
  archived: { label: discountsMessages.statuses.archived, tone: 'neutral' },
} as const;

const options = (labels: Record<string, typeof m.title>) =>
  Object.entries(labels).map(([value, label]) => ({ value, label }));

/** The vouchers list of F13 §12.3 on the F25.4 framework; search also matches exact codes. */
export const vouchersList: ListDefinition<VoucherRow> = {
  resourceKey: 'vouchers',
  operation: voucherList,
  title: m.title,
  resourceName: m.resource,
  countLabel: m.count,
  rowLabel: (row) => row.name,
  rowHref: (row, base) => `${base}/vouchers/${row.id}`,
  defaultSort: [{ field: 'created_at', direction: 'desc' }],
  statusTabs: { field: 'status' },
  columns: [
    { key: 'name', label: m.columns.name, type: 'link', sortable: true, default: true },
    {
      key: 'code',
      label: m.columns.code,
      type: 'custom',
      default: true,
      render: (row) =>
        createElement(VoucherCodeCell, {
          code: (row.code as string | null) ?? null,
          count: Number(row.codes_count),
        }),
    },
    {
      key: 'type',
      label: m.columns.type,
      type: 'custom',
      default: true,
      render: (row) => createElement(VoucherLabelCell, { value: String(row.type), kind: 'type' }),
    },
    { key: 'status', label: m.columns.status, type: 'status', statuses: STATUSES, default: true },
    {
      key: 'usage_count',
      label: m.columns.usage,
      type: 'custom',
      sortable: true,
      default: true,
      render: (row) =>
        createElement(VoucherUsageCell, {
          used: Number(row.usage_count),
          limit: (row.usage_limit as number | null) ?? null,
        }),
    },
    { key: 'ends_at', label: m.columns.endsAt, type: 'datetime', sortable: true, default: true },
    {
      key: 'source',
      label: m.columns.source,
      type: 'custom',
      render: (row) =>
        createElement(VoucherLabelCell, { value: String(row.source), kind: 'source' }),
    },
    { key: 'updated_at', label: m.columns.updated, type: 'datetime' },
  ],
  filterFields: [
    { key: 'name', label: m.filters.name, editor: 'text', ops: ['contains'] },
    {
      key: 'status',
      label: m.filters.status,
      editor: 'multi_select',
      options: options(discountsMessages.statuses),
    },
    { key: 'type', label: m.filters.type, editor: 'multi_select', options: options(m.types) },
    {
      key: 'code_mode',
      label: m.filters.codeMode,
      editor: 'multi_select',
      options: options(m.codeModes),
    },
    {
      key: 'source',
      label: m.filters.source,
      editor: 'multi_select',
      options: options({
        manual: m.sources.manual,
        automation: m.sources.automation,
        loyalty: m.sources.loyalty,
        referral: m.sources.referral,
        api: m.sources.api,
        import: m.sources.import,
      }),
    },
  ],
  bulkActions: [
    {
      key: 'pause',
      label: m.bulk.pause,
      permission: 'discounts:publish',
      idsOnly: true,
      run: each(voucherPause),
    },
    {
      key: 'resume',
      label: m.bulk.resume,
      permission: 'discounts:publish',
      idsOnly: true,
      run: each(voucherResume),
    },
    {
      key: 'end',
      label: m.bulk.end,
      permission: 'discounts:publish',
      destructive: true,
      idsOnly: true,
      run: each(voucherEnd),
    },
    {
      key: 'archive',
      label: m.bulk.archive,
      permission: 'discounts:write',
      idsOnly: true,
      run: each(voucherArchive),
    },
  ],
  primaryAction: {
    label: m.create,
    href: (base) => `${base}/vouchers/new`,
    permission: 'discounts:write',
  },
  emptyState: {
    title: m.emptyTitle,
    body: m.emptyBody,
    cta: { label: m.create, href: (base) => `${base}/vouchers/new`, permission: 'discounts:write' },
  },
};
