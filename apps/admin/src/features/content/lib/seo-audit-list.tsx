import { callOperation } from '@commerce/api-client';
import {
  SEO_AUDIT_CODES,
  SEO_AUDIT_ENTITY_TYPE_VALUES,
  SEO_AUDIT_ISSUE_STATUS_VALUES,
  SEO_AUDIT_SEVERITY_VALUES,
  seoAuditIgnore,
  seoAuditIssues,
  seoAuditUnignore,
  type SeoAuditIssue,
} from '@commerce/contracts';
import { useT } from '../../../shared/i18n';
import type { BulkRequest, ListDefinition, ListRow } from '../../../shared/list';
import { contentMessages } from './messages';

const m = contentMessages.audit;

type IssueRow = SeoAuditIssue & ListRow;

function idsOf(request: BulkRequest): string[] {
  return request.kind === 'ids' ? [...request.ids] : [];
}

/** The dashboard link of an audited item, where it has one. */
export function entityHref(
  issue: Pick<SeoAuditIssue, 'entity'> & Partial<Pick<SeoAuditIssue, 'details'>>,
  base: string,
): string {
  const { type, id } = issue.entity;
  switch (type) {
    case 'page':
      return `${base}/pages/${id}`;
    case 'category':
      return `${base}/categories?item=${id}`;
    case 'collection':
      return `${base}/collections?item=${id}`;
    case 'brand':
      return `${base}/brands?item=${id}`;
    case 'url_redirect':
      return `${base}/marketing/seo?item=${id}`;
    case 'seo_settings':
      return `${base}/settings/seo`;
    case 'product':
      return `${base}/products/${id}`;
    case 'menu_item': {
      const menu = issue.details?.['menu'];
      return typeof menu === 'string' ? `${base}/menus/${menu}` : `${base}/menus`;
    }
    case 'product_variant':
    case 'asset':
      return `${base}/marketing/seo/audit`;
  }
}

function IssueCell({ issue }: { issue: SeoAuditIssue }) {
  const t = useT();
  return <>{t(m.codes[issue.code])}</>;
}

function EntityCell({ issue }: { issue: SeoAuditIssue }) {
  const t = useT();
  return (
    <span className="flex flex-col">
      <span>{issue.entity.label}</span>
      <span className="text-xs text-muted-foreground">{t(m.entityTypes[issue.entity.type])}</span>
    </span>
  );
}

/** The issue's details as data: `key: value` pairs (lengths, limits, links, duplicates). */
export function detailsText(details: Readonly<Record<string, unknown>>): string {
  return Object.entries(details)
    .filter(([, value]) => value !== null && value !== undefined)
    .map(([key, value]) => `${key}: ${Array.isArray(value) ? value.join(', ') : String(value)}`)
    .join(' · ');
}

export const SEVERITY_TONES = {
  error: { label: m.severities.error, tone: 'bad' },
  warning: { label: m.severities.warning, tone: 'warn' },
  info: { label: m.severities.info, tone: 'info' },
} as const;
const STATUS_TONES = {
  open: { label: m.statuses.open, tone: 'warn' },
  ignored: { label: m.statuses.ignored, tone: 'neutral' },
  resolved: { label: m.statuses.resolved, tone: 'ok' },
} as const;

/** `/marketing/seo/audit`: the issues of the SEO audit (F21 §12.7, slice F21.10). */
export const seoAuditList = ({
  channels,
  language,
}: {
  channels: readonly { id: string; name: string }[];
  /** The dashboard language, for the names of content languages. */
  language: string;
}): ListDefinition<IssueRow> => ({
  resourceKey: 'seo_audit_issues',
  operation: seoAuditIssues,
  title: m.title,
  resourceName: m.resource,
  countLabel: m.count,
  rowLabel: (row) => row.entity.label,
  rowHref: (row, base) => entityHref(row, base),
  export: { entity: 'seo_audit_issues', permission: 'exports:run' },
  defaultSort: [
    { field: 'severity', direction: 'asc' },
    { field: 'code', direction: 'asc' },
  ],
  columns: [
    {
      key: 'code',
      label: m.columns.issue,
      type: 'custom',
      sortable: true,
      default: true,
      render: (row) => <IssueCell issue={row as IssueRow} />,
    },
    {
      key: 'severity',
      label: m.columns.severity,
      type: 'status',
      statuses: SEVERITY_TONES,
      sortable: true,
      default: true,
    },
    {
      key: 'entity',
      label: m.columns.entity,
      type: 'custom',
      default: true,
      render: (row) => <EntityCell issue={row as IssueRow} />,
    },
    {
      key: 'details',
      label: m.columns.details,
      type: 'custom',
      default: true,
      render: (row) => detailsText((row as IssueRow).details),
    },
    {
      key: 'where',
      label: m.columns.where,
      type: 'custom',
      default: true,
      render: (row) => {
        const { channel_id: channelId, locale } = row as IssueRow;
        if (locale !== null) {
          return new Intl.DisplayNames([language], { type: 'language' }).of(locale) ?? locale;
        }
        return channels.find((channel) => channel.id === channelId)?.name ?? null;
      },
    },
    {
      key: 'status',
      label: m.columns.status,
      type: 'status',
      statuses: STATUS_TONES,
      default: true,
    },
    {
      key: 'last_seen_at',
      label: m.columns.lastSeen,
      type: 'datetime',
      sortable: true,
      default: true,
    },
  ],
  filterFields: [
    {
      key: 'severity',
      label: m.filters.severity,
      editor: 'multi_select',
      options: SEO_AUDIT_SEVERITY_VALUES.map((value) => ({ value, label: m.severities[value] })),
    },
    {
      key: 'code',
      label: m.filters.code,
      editor: 'multi_select',
      options: SEO_AUDIT_CODES.map((value) => ({ value, label: m.codes[value] })),
    },
    {
      key: 'status',
      label: m.filters.status,
      editor: 'multi_select',
      options: SEO_AUDIT_ISSUE_STATUS_VALUES.map((value) => ({ value, label: m.statuses[value] })),
    },
    {
      key: 'entity_type',
      label: m.filters.entityType,
      editor: 'multi_select',
      options: SEO_AUDIT_ENTITY_TYPE_VALUES.map((value) => ({
        value,
        label: m.entityTypes[value],
      })),
    },
  ],
  bulkActions: [
    {
      key: 'ignore',
      label: m.bulk.ignore,
      permission: 'seo:write',
      idsOnly: true,
      maxSync: 500,
      run: async (request, { api }) => {
        await callOperation(api, seoAuditIgnore, { issue_ids: idsOf(request) });
        return { status: 'done' };
      },
    },
    {
      key: 'unignore',
      label: m.bulk.unignore,
      permission: 'seo:write',
      idsOnly: true,
      maxSync: 500,
      run: async (request, { api }) => {
        await callOperation(api, seoAuditUnignore, { issue_ids: idsOf(request) });
        return { status: 'done' };
      },
    },
  ],
  emptyState: { title: m.emptyTitle, body: m.emptyBody },
});
