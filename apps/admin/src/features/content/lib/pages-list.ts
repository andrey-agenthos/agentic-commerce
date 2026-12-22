import { callOperation } from '@commerce/api-client';
import {
  menuList,
  pageList,
  pageTypeList,
  REDIRECT_MATCH_TYPE_VALUES,
  REDIRECT_ORIGIN_VALUES,
  urlRedirectBulkDelete,
  urlRedirectBulkDisable,
  urlRedirectBulkEnable,
  urlRedirectList,
  type MenuSummary,
  type UrlRedirect,
  type Page,
  type PageType,
} from '@commerce/contracts';
import type { BulkRequest, ListDefinition, ListRow } from '../../../shared/list';
import { contentMessages as m } from './messages';

type PageRow = Page & ListRow;
type PageTypeRow = PageType & ListRow;
type MenuListRow = MenuSummary & ListRow;
type RedirectRow = UrlRedirect & ListRow;

function idsOf(request: BulkRequest): string[] {
  return request.kind === 'ids' ? [...request.ids] : [];
}

const STATES = {
  draft: { label: m.state.draft, tone: 'neutral' },
  scheduled: { label: m.state.scheduled, tone: 'info' },
  published: { label: m.state.published, tone: 'ok' },
  expired: { label: m.state.expired, tone: 'warn' },
  archived: { label: m.state.archived, tone: 'neutral' },
  trashed: { label: m.state.trashed, tone: 'bad' },
} as const;

/** F21 §12.3 pages list on the F25.4 framework. */
export const pagesList: ListDefinition<PageRow> = {
  resourceKey: 'pages',
  operation: pageList,
  title: m.pages.title,
  resourceName: m.pages.resource,
  countLabel: m.pages.count,
  rowLabel: (row) => row.title,
  rowHref: (row, base) => `${base}/pages/${row.id}`,
  defaultSort: [{ field: 'updated_at', direction: 'desc' }],
  columns: [
    { key: 'title', label: m.pages.columns.title, type: 'link', sortable: true, default: true },
    { key: 'page_type.name', label: m.pages.columns.type, type: 'text', default: true },
    {
      key: 'state',
      label: m.pages.columns.state,
      type: 'status',
      statuses: STATES,
      default: true,
    },
    { key: 'path', label: m.pages.columns.path, type: 'text', default: true },
    {
      key: 'updated_at',
      label: m.pages.columns.updatedAt,
      type: 'datetime',
      sortable: true,
      default: true,
    },
  ],
  filterFields: [{ key: 'title', label: m.pages.filters.title, editor: 'text', ops: ['contains'] }],
  primaryAction: {
    label: m.pages.create,
    href: (base) => `${base}/pages/new`,
    permission: 'pages:write',
  },
  emptyState: {
    title: m.pages.emptyTitle,
    body: m.pages.emptyBody,
    cta: { label: m.pages.create, href: (base) => `${base}/pages/new`, permission: 'pages:write' },
  },
};

/** F21 §12.1 content models list. */
export const pageTypesList: ListDefinition<PageTypeRow> = {
  resourceKey: 'page_types',
  operation: pageTypeList,
  title: m.types.title,
  resourceName: m.types.resource,
  countLabel: m.types.count,
  rowLabel: (row) => row.name,
  rowHref: (row, base) => `${base}/page-types?item=${row.id}`,
  defaultSort: [{ field: 'sort', direction: 'asc' }],
  columns: [
    { key: 'name', label: m.types.columns.name, type: 'link', sortable: true, default: true },
    { key: 'slug', label: m.types.columns.slug, type: 'text', default: true },
    { key: 'url_prefix', label: m.types.columns.prefix, type: 'text', default: true },
    { key: 'is_routable', label: m.types.columns.routable, type: 'boolean', default: true },
    {
      key: 'attributes.length',
      label: m.types.columns.attributes,
      type: 'number',
      default: true,
    },
    { key: 'page_count', label: m.types.columns.pages, type: 'number', default: true },
  ],
  filterFields: [{ key: 'name', label: m.types.filters.name, editor: 'text', ops: ['contains'] }],
  primaryAction: {
    label: m.types.create,
    href: (base) => `${base}/page-types?item=new`,
    permission: 'page_types:write',
  },
  emptyState: {
    title: m.types.emptyTitle,
    body: m.types.emptyBody,
    cta: {
      label: m.types.create,
      href: (base) => `${base}/page-types?item=new`,
      permission: 'page_types:write',
    },
  },
};

/** F21 §12.5 menus list. */
export const menusList: ListDefinition<MenuListRow> = {
  resourceKey: 'menus',
  operation: menuList,
  title: m.menus.title,
  resourceName: m.menus.resource,
  countLabel: m.menus.count,
  rowLabel: (row) => row.name,
  rowHref: (row, base) => `${base}/menus/${row.id}`,
  defaultSort: [{ field: 'name', direction: 'asc' }],
  columns: [
    { key: 'name', label: m.menus.columns.name, type: 'link', sortable: true, default: true },
    { key: 'slug', label: m.menus.columns.slug, type: 'text', default: true },
    { key: 'placement', label: m.menus.columns.placement, type: 'text', default: true },
    { key: 'item_count', label: m.menus.columns.items, type: 'number', default: true },
    {
      key: 'updated_at',
      label: m.menus.columns.updatedAt,
      type: 'datetime',
      sortable: true,
      default: true,
    },
  ],
  filterFields: [{ key: 'name', label: m.menus.filters.name, editor: 'text', ops: ['contains'] }],
  primaryAction: {
    label: m.menus.create,
    href: (base) => `${base}/menus/new`,
    permission: 'menus:write',
  },
  emptyState: {
    title: m.menus.emptyTitle,
    body: m.menus.emptyBody,
    cta: { label: m.menus.create, href: (base) => `${base}/menus/new`, permission: 'menus:write' },
  },
};

const ORIGIN_TONES = {
  manual: { label: m.redirects.origins.manual, tone: 'neutral' },
  auto_slug_change: { label: m.redirects.origins.auto_slug_change, tone: 'info' },
  auto_path_change: { label: m.redirects.origins.auto_path_change, tone: 'info' },
  auto_delete: { label: m.redirects.origins.auto_delete, tone: 'warn' },
  import: { label: m.redirects.origins.import, tone: 'neutral' },
  app: { label: m.redirects.origins.app, tone: 'neutral' },
  migration: { label: m.redirects.origins.migration, tone: 'neutral' },
} as const;

/** F21 §12.7 redirects list (MVP part). */
export const redirectsList: ListDefinition<RedirectRow> = {
  resourceKey: 'url_redirects',
  operation: urlRedirectList,
  title: m.redirects.title,
  resourceName: m.redirects.resource,
  countLabel: m.redirects.count,
  rowLabel: (row) => row.source_path,
  rowHref: (row, base) => `${base}/marketing/seo?item=${row.id}`,
  defaultSort: [{ field: 'created_at', direction: 'desc' }],
  columns: [
    {
      key: 'source_path',
      label: m.redirects.columns.source,
      type: 'link',
      sortable: true,
      default: true,
    },
    { key: 'match_type', label: m.redirects.columns.matchType, type: 'text', default: true },
    {
      key: 'target',
      label: m.redirects.columns.target,
      type: 'custom',
      default: true,
      render: (row) => {
        const redirect = row as RedirectRow;
        return (
          redirect.target_path ??
          redirect.target_url ??
          (redirect.target_entity
            ? `${redirect.target_entity.type}: ${redirect.target_entity.id ?? '/'}`
            : null)
        );
      },
    },
    { key: 'status_code', label: m.redirects.columns.status, type: 'number', default: true },
    {
      key: 'origin',
      label: m.redirects.columns.origin,
      type: 'status',
      statuses: ORIGIN_TONES,
      default: true,
    },
    {
      key: 'hit_count',
      label: m.redirects.columns.hits,
      type: 'number',
      sortable: true,
      default: true,
    },
    {
      key: 'last_hit_at',
      label: m.redirects.columns.lastHit,
      type: 'datetime',
      sortable: true,
      default: true,
    },
    { key: 'is_enabled', label: m.redirects.columns.enabled, type: 'boolean', default: true },
    {
      key: 'created_at',
      label: m.redirects.columns.created,
      type: 'datetime',
      sortable: true,
      default: true,
    },
  ],
  filterFields: [
    {
      key: 'match_type',
      label: m.redirects.filters.matchType,
      editor: 'multi_select',
      options: REDIRECT_MATCH_TYPE_VALUES.map((value) => ({
        value,
        label: m.redirects.matchTypes[value],
      })),
    },
    {
      key: 'origin',
      label: m.redirects.filters.origin,
      editor: 'multi_select',
      options: REDIRECT_ORIGIN_VALUES.map((value) => ({
        value,
        label: m.redirects.origins[value],
      })),
    },
    { key: 'hit_count', label: m.redirects.filters.hits, editor: 'number_range' },
    { key: 'last_hit_at', label: m.redirects.filters.lastHit, editor: 'date_range' },
  ],
  bulkActions: [
    {
      key: 'enable',
      label: m.redirects.bulk.enable,
      permission: 'seo:write',
      idsOnly: true,
      run: async (request, { api }) => {
        await callOperation(api, urlRedirectBulkEnable, { ids: idsOf(request) });
        return { status: 'done' };
      },
    },
    {
      key: 'disable',
      label: m.redirects.bulk.disable,
      permission: 'seo:write',
      idsOnly: true,
      run: async (request, { api }) => {
        await callOperation(api, urlRedirectBulkDisable, { ids: idsOf(request) });
        return { status: 'done' };
      },
    },
    {
      key: 'delete',
      label: m.redirects.bulk.delete,
      permission: 'seo:write',
      destructive: true,
      idsOnly: true,
      run: async (request, { api }) => {
        await callOperation(api, urlRedirectBulkDelete, { ids: idsOf(request) });
        return { status: 'done' };
      },
    },
  ],
  primaryAction: {
    label: m.redirects.create,
    href: (base) => `${base}/marketing/seo?item=new`,
    permission: 'seo:write',
  },
  secondaryActions: [
    {
      label: m.audit.open,
      href: (base) => `${base}/marketing/seo/audit`,
      permission: 'seo:read',
    },
  ],
  emptyState: {
    title: m.redirects.emptyTitle,
    body: m.redirects.emptyBody,
    cta: {
      label: m.redirects.create,
      href: (base) => `${base}/marketing/seo?item=new`,
      permission: 'seo:write',
    },
  },
};
