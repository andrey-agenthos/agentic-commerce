import {
  PAGE_STATE_VALUES,
  pageBulkArchive,
  pageBulkDelete,
  pageBulkPublish,
  pageBulkUnpublish,
  pageList,
  type Page,
  type PageType,
} from '@commerce/contracts';
import type {
  FilterChip,
  FilterFieldDef,
  ListColumn,
  ListDefinition,
  ListRow,
} from '../../../shared/list';
import { BulkChannelsDialog, BulkPagesDialog } from '../components/bulk-pages-dialog';
import { PageChannels } from '../components/page-channels';
import { PageIssues } from '../components/page-issues';
import { contentMessages as m } from './messages';

type PageRow = Page & ListRow;

const ATTRIBUTE = 'attribute.';

const STATES = {
  draft: { label: m.state.draft, tone: 'neutral' },
  scheduled: { label: m.state.scheduled, tone: 'info' },
  published: { label: m.state.published, tone: 'ok' },
  expired: { label: m.state.expired, tone: 'warn' },
  archived: { label: m.state.archived, tone: 'neutral' },
  trashed: { label: m.state.trashed, tone: 'bad' },
} as const;

const list = (value: FilterChip['value']): string[] =>
  (Array.isArray(value) ? value : [value]).map(String);

/** Chips that are no field of the row go to the inputs of `page.list`, the rest is its filter. */
export function mapPageFilters(chips: readonly FilterChip[]): {
  filter: FilterChip[];
  extra: Record<string, unknown>;
} {
  const filter: FilterChip[] = [];
  const extra: Record<string, unknown> = {};
  const attributes: { slug: string; values: string[] }[] = [];
  for (const chip of chips) {
    if (chip.field.startsWith(ATTRIBUTE)) {
      attributes.push({ slug: chip.field.slice(ATTRIBUTE.length), values: list(chip.value) });
    } else if (chip.field === 'state' || chip.field === 'missing_translation') {
      extra[chip.field] = list(chip.value).join(',');
    } else if (chip.field === 'has_audit_issues') {
      extra[chip.field] = chip.value === true;
    } else {
      filter.push(chip);
    }
  }
  // A GET list carries the array as JSON text (F04 9.3.3).
  if (attributes.length > 0) extra['attributes'] = JSON.stringify(attributes);
  return { filter, extra };
}

/** The one page type the chips name (its tab), if there is one. */
export function selectedType(
  chips: readonly FilterChip[],
  types: readonly PageType[],
): PageType | undefined {
  const values = chips
    .filter((chip) => chip.field === 'page_type_id')
    .flatMap((chip) => list(chip.value));
  return values.length === 1 ? types.find((type) => type.id === values[0]) : undefined;
}

export type PageListAttribute = {
  id: string;
  slug: string;
  name: string;
  isColumn: boolean;
  /** The values to filter by; null when the attribute is no filter. */
  values: readonly { id: string; name: string }[] | null;
};

/**
 * F21 §12.3 pages list on the F25.4 framework: a tab per page type, and with one type picked the
 * columns and filters of its attributes (§5.2 `is_list_column`, `is_filterable`).
 */
export function pagesList({
  types,
  attributes,
  channels,
  locales,
  language,
}: {
  types: readonly PageType[];
  attributes: readonly PageListAttribute[];
  channels: readonly { id: string; name: string }[];
  /** The content languages other than the one pages are written in. */
  locales: readonly string[];
  /** The dashboard language, for the names of content languages. */
  language: string;
}): ListDefinition<PageRow> {
  const names = new Intl.DisplayNames([language], { type: 'language' });
  const columns: ListColumn[] = [
    { key: 'title', label: m.pages.columns.title, type: 'link', sortable: true, default: true },
    { key: 'page_type.name', label: m.pages.columns.type, type: 'text', default: true },
    {
      key: 'state',
      label: m.pages.columns.state,
      type: 'status',
      statuses: STATES,
      default: true,
    },
    ...attributes
      .filter((attribute) => attribute.isColumn)
      .map((attribute): ListColumn => ({
        key: `${ATTRIBUTE}${attribute.slug}`,
        label: m.pages.columns.attribute,
        labelText: attribute.name,
        type: 'custom',
        default: true,
        render: (row) =>
          (row as PageRow).attributes.find((entry) => entry.attribute.slug === attribute.slug)
            ?.display_value ?? null,
      })),
    { key: 'path', label: m.pages.columns.path, type: 'text', default: true },
    {
      key: 'seo_issues',
      label: m.pages.columns.seo,
      type: 'custom',
      default: true,
      render: (row) => <PageIssues issues={(row as PageRow).seo_issues ?? null} />,
    },
    {
      key: 'channel_ids',
      label: m.pages.columns.channels,
      type: 'custom',
      render: (row) => <PageChannels page={row as PageRow} channels={channels} />,
    },
    ...(locales.length === 0
      ? []
      : [
          {
            key: 'translations',
            label: m.pages.columns.languages,
            type: 'custom',
            // The language the page is written in counts as one.
            render: (row: ListRow) => {
              const done = (row as PageRow).translations.filter(
                (entry) => entry.title && locales.includes(entry.locale),
              );
              return `${String(done.length + 1)}/${String(locales.length + 1)}`;
            },
          } satisfies ListColumn,
        ]),
    {
      key: 'published_at',
      label: m.pages.columns.publishedAt,
      type: 'datetime',
      sortable: true,
    },
    {
      key: 'updated_at',
      label: m.pages.columns.updatedAt,
      type: 'datetime',
      sortable: true,
      default: true,
    },
  ];
  const filterFields: FilterFieldDef[] = [
    {
      key: 'page_type_id',
      label: m.pages.columns.type,
      editor: 'multi_select',
      options: types.map((type) => ({
        value: type.id,
        label: m.pages.columns.type,
        labelText: type.name,
      })),
    },
    {
      key: 'state',
      label: m.pages.columns.state,
      editor: 'multi_select',
      options: PAGE_STATE_VALUES.map((value) => ({ value, label: m.state[value] })),
    },
    ...attributes.flatMap((attribute): FilterFieldDef[] =>
      attribute.values === null
        ? []
        : [
            {
              key: `${ATTRIBUTE}${attribute.slug}`,
              label: m.pages.columns.attribute,
              labelText: attribute.name,
              editor: 'multi_select',
              options: attribute.values.map((value) => ({
                value: value.id,
                label: m.pages.columns.attribute,
                labelText: value.name,
              })),
            },
          ],
    ),
    { key: 'title', label: m.pages.filters.title, editor: 'text', ops: ['contains'] },
    { key: 'published_at', label: m.pages.columns.publishedAt, editor: 'date_range' },
    { key: 'updated_at', label: m.pages.columns.updatedAt, editor: 'date_range' },
    ...(locales.length === 0
      ? []
      : [
          {
            key: 'missing_translation',
            label: m.pages.filters.missingTranslation,
            editor: 'multi_select',
            options: locales.map((value) => ({
              value,
              label: m.pages.columns.languages,
              labelText: names.of(value) ?? value,
            })),
          } satisfies FilterFieldDef,
        ]),
    { key: 'has_audit_issues', label: m.pages.filters.auditIssues, editor: 'boolean' },
    { key: 'noindex', label: m.pages.filters.noindex, editor: 'boolean' },
  ];
  return {
    resourceKey: 'pages',
    operation: pageList,
    title: m.pages.title,
    resourceName: m.pages.resource,
    countLabel: m.pages.count,
    rowLabel: (row) => row.title,
    rowHref: (row, base) => `${base}/pages/${row.id}`,
    defaultSort: [{ field: 'updated_at', direction: 'desc' }],
    ...(types.length > 1 ? { statusTabs: { field: 'page_type_id' } } : {}),
    filterMapping: mapPageFilters,
    columns,
    filterFields,
    bulkActions: [
      {
        key: 'publish',
        label: m.pages.bulk.publish,
        permission: 'pages:publish',
        idsOnly: true,
        dialog: (props) => (
          <BulkPagesDialog {...props} action="publish" operation={pageBulkPublish} />
        ),
      },
      {
        key: 'unpublish',
        label: m.pages.bulk.unpublish,
        permission: 'pages:publish',
        idsOnly: true,
        dialog: (props) => (
          <BulkPagesDialog {...props} action="unpublish" operation={pageBulkUnpublish} />
        ),
      },
      {
        key: 'archive',
        label: m.pages.bulk.archive,
        permission: 'pages:publish',
        idsOnly: true,
        dialog: (props) => (
          <BulkPagesDialog {...props} action="archive" operation={pageBulkArchive} />
        ),
      },
      {
        key: 'channels',
        label: m.pages.bulk.channels,
        permission: 'pages:write',
        idsOnly: true,
        dialog: (props) => <BulkChannelsDialog {...props} channels={channels} />,
      },
      {
        key: 'delete',
        label: m.pages.bulk.delete,
        permission: 'pages:delete',
        destructive: true,
        idsOnly: true,
        dialog: (props) => (
          <BulkPagesDialog {...props} action="delete" operation={pageBulkDelete} />
        ),
      },
    ],
    primaryAction: {
      label: m.pages.create,
      href: (base) => `${base}/pages/new`,
      permission: 'pages:write',
    },
    emptyState: {
      title: m.pages.emptyTitle,
      body: m.pages.emptyBody,
      cta: {
        label: m.pages.create,
        href: (base) => `${base}/pages/new`,
        permission: 'pages:write',
      },
    },
  };
}
