import { callOperation, type ApiClientOptions } from '@commerce/api-client';
import {
  giftCardBulkActivate,
  giftCardBulkDelete,
  giftCardList,
  GIFT_CARD_SOURCES,
  GIFT_CARD_STATUSES,
} from '@commerce/contracts';
import { createElement } from 'react';
import type { BulkRequest, ListDefinition } from '../../../shared/list';
import { BalanceCell, CodeCell, RecipientCell, SourceCell } from '../components/gift-card-cells';
import { DeactivateBulkDialog, ExportBulkDialog } from '../components/gift-card-dialogs';
import { giftCardMessages as m } from './messages';

export type GiftCardRow = {
  id: string;
  masked_code: string;
  status: string;
  currency: string;
  initial_balance: string;
  current_balance: string;
  is_promotional: boolean;
  issued_to_email: string | null;
  recipient_email: string | null;
  source: string;
  [key: string]: unknown;
};

const idsOf = (request: BulkRequest): string[] => (request.kind === 'ids' ? [...request.ids] : []);

const STATUSES = {
  pending: { label: m.statuses.pending, tone: 'info' },
  active: { label: m.statuses.active, tone: 'ok' },
  deactivated: { label: m.statuses.deactivated, tone: 'warn' },
  expired: { label: m.statuses.expired, tone: 'neutral' },
} as const;

/** The gift cards list of F13 §12.8 on the F25.4 framework; search matches the last four characters and emails. */
export const giftCardsList: ListDefinition<GiftCardRow> = {
  resourceKey: 'gift-cards',
  operation: giftCardList,
  title: m.title,
  resourceName: m.resource,
  countLabel: m.count,
  rowLabel: (row) => row.masked_code,
  rowHref: (row, base) => `${base}/gift-cards/${row.id}`,
  defaultSort: [{ field: 'created_at', direction: 'desc' }],
  statusTabs: { field: 'status' },
  columns: [
    {
      key: 'masked_code',
      label: m.columns.code,
      type: 'custom',
      default: true,
      render: (row) =>
        createElement(CodeCell, {
          masked: String(row.masked_code),
          promotional: row.is_promotional === true,
        }),
    },
    { key: 'status', label: m.columns.status, type: 'status', statuses: STATUSES, default: true },
    {
      key: 'current_balance',
      label: m.columns.balance,
      type: 'custom',
      sortable: true,
      default: true,
      render: (row) =>
        createElement(BalanceCell, {
          current: String(row.current_balance),
          initial: String(row.initial_balance),
          currency: String(row.currency),
        }),
    },
    {
      key: 'issued_to_email',
      label: m.columns.recipient,
      type: 'custom',
      default: true,
      render: (row) =>
        createElement(RecipientCell, {
          email: (row.issued_to_email as string | null) ?? null,
          recipient: (row.recipient_email as string | null) ?? null,
        }),
    },
    {
      key: 'source',
      label: m.columns.source,
      type: 'custom',
      default: true,
      render: (row) => createElement(SourceCell, { source: row.source as keyof typeof m.sources }),
    },
    { key: 'tags', label: m.columns.tags, type: 'tags' },
    { key: 'expires_at', label: m.columns.expires, type: 'date', sortable: true, default: true },
    { key: 'last_used_at', label: m.columns.lastUsed, type: 'datetime', sortable: true },
    { key: 'created_at', label: m.columns.created, type: 'datetime', sortable: true },
  ],
  filterFields: [
    {
      key: 'status',
      label: m.filters.status,
      editor: 'multi_select',
      options: GIFT_CARD_STATUSES.map((value) => ({ value, label: m.statuses[value] })),
    },
    { key: 'currency', label: m.filters.currency, editor: 'text', ops: ['eq'] },
    {
      key: 'source',
      label: m.filters.source,
      editor: 'multi_select',
      options: GIFT_CARD_SOURCES.map((value) => ({ value, label: m.sources[value] })),
    },
    { key: 'is_promotional', label: m.filters.promotional, editor: 'boolean' },
    { key: 'current_balance', label: m.filters.balance, editor: 'number_range' },
    { key: 'expires_at', label: m.filters.expires, editor: 'date_range' },
    { key: 'created_at', label: m.filters.created, editor: 'date_range' },
  ],
  bulkActions: [
    {
      key: 'activate',
      label: m.bulk.activate,
      permission: 'gift_cards:write',
      idsOnly: true,
      run: async (request: BulkRequest, context: { api: ApiClientOptions }) => {
        await callOperation(context.api, giftCardBulkActivate, { ids: idsOf(request) });
        return { status: 'done' } as const;
      },
    },
    {
      key: 'deactivate',
      label: m.bulk.deactivate,
      permission: 'gift_cards:write',
      idsOnly: true,
      dialog: (props) => createElement(DeactivateBulkDialog, props),
    },
    {
      key: 'export',
      label: m.exportCards.action,
      permission: 'gift_cards:export',
      dialog: (props) => createElement(ExportBulkDialog, props),
    },
    {
      key: 'delete',
      label: m.bulk.delete,
      permission: 'gift_cards:delete',
      destructive: true,
      idsOnly: true,
      run: async (request: BulkRequest, context: { api: ApiClientOptions }) => {
        await callOperation(context.api, giftCardBulkDelete, { ids: idsOf(request) });
        return { status: 'done' } as const;
      },
    },
  ],
  primaryAction: {
    label: m.issue,
    href: (base) => `${base}/gift-cards/new`,
    permission: 'gift_cards:write',
  },
  secondaryActions: [
    {
      label: m.bulkIssue.open,
      href: (base) => `${base}/gift-cards/bulk`,
      permission: { all: ['gift_cards:write', 'gift_cards:export'] },
    },
  ],
  emptyState: {
    title: m.emptyTitle,
    body: m.emptyBody,
    cta: {
      label: m.issue,
      href: (base) => `${base}/gift-cards/new`,
      permission: 'gift_cards:write',
    },
  },
};
