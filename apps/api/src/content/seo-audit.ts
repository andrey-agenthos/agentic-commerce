import {
  ApiError,
  brandGet,
  brandList,
  categoryGet,
  categoryList,
  channelList,
  collectionGet,
  collectionList,
  decodePublicId,
  encodePublicId,
  MAX_SEO_AUDIT_EXPORT,
  productGet,
  resolveList,
  type ListSpec,
  type Operation,
  type SeoAuditCode,
  type SeoAuditIssue,
  type RouteResult,
  type SeoAuditRun,
  type SeoAuditScope,
  type seoAuditExport,
  type seoAuditIgnore,
  type seoAuditIssues,
  type seoAuditRunOp,
  type seoAuditRuns,
  type seoAuditUnignore,
} from '@commerce/contracts';
import { and, db, eq, inArray, isNull, newId, schema, sql } from '@commerce/db';
import type { z } from 'zod';
import { predicateToSql, type FilterColumns } from '../attributes/sql-filter.js';
import { emit, environmentOf, writeAudit } from '../attributes/support.js';
import { jobContext } from '../checkout/auto-complete.js';
import { invoke } from '../gateway/invoke.js';
import type { OperationContext, OperationHandler, OperationHandlers } from '../gateway/handlers.js';
import { createCursorCodec } from '../lists/cursor.js';
import { buildPage, keysetWhere, orderBy, type SortColumns } from '../lists/index.js';
import { escapeLike } from '../media/rules.js';
import { csvLine } from '../price-lists/csv.js';
import { channelUrls } from './entity-urls.js';
import { TARGETS, type TargetType } from './menus.js';
import { isVisible, pageSourceHash, RESERVED_ROOT_SEGMENTS } from './pages.js';
import type { ContentDependencies } from './ports.js';
import {
  assetChecks,
  blockingRule,
  canonicalCheck,
  contentOf,
  duplicates,
  entityChecks,
  hiddenIn,
  hostOf,
  internalPath,
  md5,
  robotsRules,
  thresholdsOf,
  translationChecks,
  UNUSED_DAYS,
  type AuditAsset,
  type AuditChannel,
  type ContentLink,
  type EntityType,
  type Found,
  type PathLink,
  type Settings,
  type Severity,
  type Subject,
  type Targets,
} from './seo-audit-checks.js';
import { plain } from './seo-meta.js';
import { loadSeoSettings, presentSeoSettings } from './seo-settings.js';
import { effectiveSitemapConfig, renderRobots } from './sitemaps.js';

// F21 §8.9 SEO audit (slice F21.10). A run is synchronous: it reads the pages, menus and redirects
// (own tables), the products (a port F07 implements), the categories, collections and brands
// (their admin list operations, never their tables) and the SEO settings, runs the checks of
// §8.9.2 (seo-audit-checks.ts) and upserts one row per issue by fingerprint. Issues not found
// again are resolved. The nightly job (seo-audit-job.ts) makes the same run.

type RunRow = schema.SeoAuditRunRow;
type IssueRow = schema.SeoAuditIssueRow;
type Environment = Parameters<typeof jobContext>[0];
const MAX_LIST_PAGES = 100;
const KEEP_RUNS = 30;
const WRITE_BATCH = 500;
/** Different addresses one run asks the route resolution for, so a run stays bounded. */
const MAX_PATHS = 2_000;
const SEVERITY_RANK = sql`case severity when 'error' then 0 when 'warning' then 1 else 2 end`;

const LIST_SPEC: ListSpec = {
  filters: {
    code: ['eq', 'in'],
    severity: ['eq', 'in'],
    status: ['eq', 'in'],
    entity_type: ['eq', 'in'],
    channel_id: ['eq', 'in', 'is_null'],
    locale: ['eq', 'in', 'is_null'],
  },
  sortable: ['severity', 'code', 'last_seen_at'],
  defaultSort: [
    { field: 'severity', direction: 'asc' },
    { field: 'code', direction: 'asc' },
  ],
};
const SORT_COLUMNS: SortColumns = {
  id: sql`id`,
  severity: sql`severity_rank`,
  code: sql`code`,
  last_seen_at: sql`last_seen_at`,
};
const FILTER_COLUMNS: FilterColumns = {
  id: { expr: sql`id`, type: 'uuid', prefix: 'sai' },
  code: { expr: sql`code`, type: 'text' },
  severity: { expr: sql`severity`, type: 'text' },
  status: { expr: sql`status`, type: 'text' },
  entity_type: { expr: sql`entity_type`, type: 'text' },
  channel_id: { expr: sql`channel_id`, type: 'uuid', prefix: 'chn' },
  locale: { expr: sql`locale`, type: 'text' },
};

const ENTITY_PREFIX: Partial<Record<EntityType, string>> = {
  product: 'prd',
  category: 'cat',
  collection: 'col',
  brand: 'brd',
  page: 'pag',
  menu_item: 'mni',
  url_redirect: 'rdr',
};

function presentRun(row: RunRow): SeoAuditRun {
  const summary = row.summary as NonNullable<SeoAuditRun['summary']> | Record<string, never>;
  return {
    id: encodePublicId('sar', row.id),
    scope: Object.keys(row.scope).length === 0 ? null : row.scope,
    trigger: row.trigger,
    status: row.status,
    summary: 'score' in summary ? (summary as NonNullable<SeoAuditRun['summary']>) : null,
    started_at: row.started_at?.toISOString() ?? null,
    finished_at: row.finished_at?.toISOString() ?? null,
    created_at: row.created_at.toISOString(),
    error_message: row.error_message,
  };
}

function presentIssue(row: IssueRow): SeoAuditIssue {
  const prefix = ENTITY_PREFIX[row.entity_type];
  return {
    id: encodePublicId('sai', row.id),
    code: row.code as SeoAuditCode,
    severity: row.severity,
    entity: {
      type: row.entity_type,
      id: prefix ? encodePublicId(prefix, row.entity_id) : row.entity_id,
      label: row.entity_label,
    },
    channel_id: row.channel_id ? encodePublicId('chn', row.channel_id) : null,
    locale: row.locale,
    details: row.details,
    status: row.status,
    ignored_reason: row.ignored_reason,
    first_seen_at: new Date(row.first_seen_at).toISOString(),
    last_seen_at: new Date(row.last_seen_at).toISOString(),
    resolved_at: row.resolved_at ? new Date(row.resolved_at).toISOString() : null,
  };
}

/** The issues of a list or export: open ones unless the filter names a status. */
function issueWhere(environmentId: string, list: ReturnType<typeof resolveList>) {
  const search = list.search
    ? sql`entity_label ilike ${`%${escapeLike(list.search)}%`}`
    : sql`true`;
  const status = JSON.stringify(list.filter ?? null).includes('status')
    ? sql`true`
    : sql`status = 'open'`;
  return sql`environment_id = ${environmentId} and ${status}
    and ${predicateToSql(list.filter, FILTER_COLUMNS)} and ${search}`;
}

/** The issues of the item a public id names. */
function ofEntity(ref: string | undefined) {
  if (ref === undefined) return sql`true`;
  for (const [type, prefix] of Object.entries(ENTITY_PREFIX)) {
    const id = decodePublicId(prefix, ref);
    if (id !== undefined) return sql`(entity_type = ${type} and entity_id = ${id})`;
  }
  return sql`false`;
}

const EXPORT_COLUMNS = [
  'code',
  'severity',
  'status',
  'entity_type',
  'entity_id',
  'entity',
  'channel',
  'locale',
  'details',
  'ignored_reason',
  'first_seen_at',
  'last_seen_at',
] as const;

/** Every item of an admin list operation, page by page. */
type ItemsOf<O extends Operation> = z.output<O['output']> extends { items: infer I } ? I : never;

async function listAll<O extends Operation>(
  handlers: OperationHandlers,
  op: O,
  context: OperationContext,
): Promise<ItemsOf<O>> {
  const items: unknown[] = [];
  let after: string | null = null;
  for (let index = 0; index < MAX_LIST_PAGES; index += 1) {
    const page = (await invoke(
      handlers,
      op,
      { first: 100, ...(after ? { after } : {}) } as z.input<O['input']>,
      context,
    )) as { items: unknown[]; page_info: { has_next_page: boolean; end_cursor: string | null } };
    items.push(...page.items);
    if (!page.page_info.has_next_page || !page.page_info.end_cursor) break;
    after = page.page_info.end_cursor;
  }
  return items as ItemsOf<O>;
}

/** The route resolution of the storefront, without counting redirect hits (F21.6). */
type ResolveRoute = (
  input: { path: string; channel?: string | undefined },
  context: OperationContext,
) => Promise<RouteResult>;
type PathProblem = { channelId: string | null; reason: 'not_found' | 'gone' };
/** Where an address of the store opens nothing, in the channels it is shown in. */
type CheckPath = (path: string, shown: ReadonlySet<string>) => Promise<PathProblem[]>;

/** §5.10: whether an issue is one of those a run with this scope looks for. */
function inScope(scope: SeoAuditScope, issue: Found): boolean {
  const has = (list: readonly string[] | undefined, value: string | null | undefined) =>
    list === undefined || value === null || value === undefined || list.includes(value);
  return (
    has(scope.entity_types, issue.entityType) &&
    has(scope.checks, issue.code) &&
    has(scope.channels, issue.channelId ? encodePublicId('chn', issue.channelId) : null) &&
    has(scope.locales, issue.locale)
  );
}

/** The same for the stored issues. */
function scopeWhere(scope: SeoAuditScope) {
  const any = (values: readonly string[]) =>
    sql`in (${sql.join(
      values.map((value) => sql`${value}`),
      sql`, `,
    )})`;
  const channels = scope.channels?.flatMap((id) => decodePublicId('chn', id) ?? []);
  return sql.join(
    [
      ...(scope.entity_types ? [sql`entity_type ${any(scope.entity_types)}`] : []),
      ...(scope.checks ? [sql`code ${any(scope.checks)}`] : []),
      ...(channels ? [sql`(channel_id is null or channel_id::text ${any(channels)})`] : []),
      ...(scope.locales ? [sql`(locale is null or locale ${any(scope.locales)})`] : []),
      sql`true`,
    ],
    sql` and `,
  );
}

export function seoAuditHandlers(
  deps: ContentDependencies,
  handlers: OperationHandlers,
  resolveRoute: ResolveRoute,
) {
  async function exists(type: string, id: string, context: OperationContext): Promise<boolean> {
    const op = {
      product: productGet,
      category: categoryGet,
      collection: collectionGet,
      brand: brandGet,
    }[type];
    if (!op) return true;
    try {
      await invoke(handlers, op as Operation, { id }, context);
      return true;
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return false;
      throw error;
    }
  }

  /** The active channels, with the locales other than the store's own. */
  async function auditChannels(context: OperationContext): Promise<AuditChannel[]> {
    const channels = (await listAll(handlers, channelList, context)).filter(
      (channel) => channel.status === 'active',
    );
    const translatable = new Map<string, boolean>();
    for (const locale of new Set(channels.flatMap((channel) => channel.locales))) {
      translatable.set(locale, await deps.locales.isTranslatable(locale));
    }
    return channels.map((channel) => ({
      id: decodePublicId('chn', channel.id) ?? channel.id,
      slug: channel.slug,
      baseUrl: channel.storefront_base_url,
      defaultLocale: channel.default_locale,
      locales: channel.locales.filter((locale) => translatable.get(locale) === true),
    }));
  }

  /** The published pages to check, and where every page that is not in the trash is visible. */
  async function loadPages(
    environmentId: string,
    channels: readonly AuditChannel[],
    targets: Targets,
  ): Promise<Subject[]> {
    const rows = await db
      .select({ page: schema.page, type: schema.pageType })
      .from(schema.page)
      .innerJoin(schema.pageType, eq(schema.pageType.id, schema.page.page_type_id))
      .where(and(eq(schema.page.environment_id, environmentId), isNull(schema.page.deleted_at)));
    const translations = await db
      .select()
      .from(schema.pageTranslation)
      .where(eq(schema.pageTranslation.environment_id, environmentId));
    const byPage = new Map<string, typeof translations>();
    for (const row of translations) {
      byPage.set(row.page_id, [...(byPage.get(row.page_id) ?? []), row]);
    }
    const slugs = new Map(rows.map(({ page }) => [page.id, page.slug]));
    const now = new Date();
    return rows.flatMap(({ page, type }) => {
      const visibleIn = new Set(
        channels.filter((channel) => isVisible(page, channel.id, now)).map(({ id }) => id),
      );
      targets.set(`page:${page.id}`, { channels: visibleIn, noindex: page.noindex });
      if (page.status !== 'published' || !type.is_routable) return [];
      const hash = pageSourceHash(page);
      const chain = [...page.path_ids.flatMap((id) => slugs.get(id) ?? []), page.slug];
      return [
        {
          entityType: 'page',
          entityId: page.id,
          publicId: encodePublicId('pag', page.id),
          slug: page.slug,
          path: `/${[...(type.url_prefix ? [type.url_prefix] : []), ...chain].join('/')}`,
          content: page.content,
          policy: 'page.content',
          type: 'page',
          name: page.title,
          customTitle: page.seo_title,
          customDescription: page.seo_description,
          text: page.excerpt ?? plain(page.content),
          templateKeys: [`page_type:${type.slug}`, 'page'],
          vars: { title: page.title, page_type: type.name, parent: '' },
          channels: visibleIn,
          noindex: page.noindex,
          canonical: page.canonical_url,
          ogImage: page.og_image_asset_id,
          images: [],
          videos: [],
          translations: (byPage.get(page.id) ?? []).map((row) => ({
            locale: row.locale,
            name: row.title,
            title: row.seo_title,
            description: row.seo_description,
            outdated: row.source_hash !== hash,
          })),
        } satisfies Subject,
      ];
    });
  }

  async function loadCatalog(
    environmentId: string,
    channels: readonly AuditChannel[],
    targets: Targets,
    context: OperationContext,
  ): Promise<Subject[]> {
    const [products, categories, collections, brands] = [
      await deps.seoProducts.published(environmentId),
      await listAll(handlers, categoryList, context),
      await listAll(handlers, collectionList, context),
      await listAll(handlers, brandList, context),
    ];
    const everywhere = new Set(channels.map(({ id }) => id));
    const nowhere = new Set<string>();
    const asset = (id: string | null) => (id === null ? null : (decodePublicId('ast', id) ?? null));
    const subject = (
      entityType: 'category' | 'collection' | 'brand',
      prefix: string,
      item: {
        id: string;
        name: string;
        slug: string;
        description: unknown;
        seo: {
          title: string | null;
          description: string | null;
          canonical_url: string | null;
          noindex: boolean;
          og_image_asset_id: string | null;
        };
        translations: readonly {
          locale: string;
          name: string | null;
          seo_title: string | null;
          seo_description: string | null;
          is_outdated: boolean;
        }[];
      },
      visibleIn: ReadonlySet<string>,
      more: {
        path?: string;
        vars?: Record<string, string>;
        image?: { asset_id: string; alt: string | null } | null;
      } = {},
    ): Subject[] => {
      const entityId = decodePublicId(prefix, item.id) ?? item.id;
      targets.set(`${entityType}:${entityId}`, { channels: visibleIn, noindex: item.seo.noindex });
      if (visibleIn.size === 0) return [];
      const image = more.image ? asset(more.image.asset_id) : null;
      return [
        {
          entityType,
          entityId,
          publicId: item.id,
          slug: item.slug,
          path: more.path ?? item.slug,
          content: item.description,
          policy: 'catalog.description',
          type: entityType,
          name: item.name,
          customTitle: item.seo.title,
          customDescription: item.seo.description,
          text: plain(item.description),
          templateKeys: [entityType],
          vars: { name: item.name, ...more.vars },
          channels: visibleIn,
          noindex: item.seo.noindex,
          canonical: item.seo.canonical_url,
          ogImage: asset(item.seo.og_image_asset_id),
          images: image === null ? [] : [{ assetId: image, alt: more.image?.alt ?? null }],
          videos: [],
          translations: item.translations.map((row) => ({
            locale: row.locale,
            name: row.name,
            title: row.seo_title,
            description: row.seo_description,
            outdated: row.is_outdated,
          })),
        },
      ];
    };
    const collectionChannels = (item: (typeof collections)[number]) =>
      new Set(
        item.channel_listings
          .filter((listing) => listing.state === 'live')
          .flatMap((listing) => decodePublicId('chn', listing.channel.id) ?? [])
          .filter((id) => everywhere.has(id)),
      );
    return [
      ...products.map((product): Subject => {
        const visibleIn = new Set(product.channels.filter((id) => everywhere.has(id)));
        return {
          entityType: 'product',
          entityId: product.id,
          publicId: encodePublicId('prd', product.id),
          slug: product.slug,
          path: product.slug,
          content: product.description,
          policy: 'product.description',
          type: 'product',
          name: product.name,
          customTitle: product.seoTitle,
          customDescription: product.seoDescription,
          text: product.shortDescription ?? plain(product.description),
          templateKeys: ['product'],
          vars: { name: product.name, brand: product.brand, category: product.category },
          channels: visibleIn,
          noindex: product.noindex,
          canonical: product.canonicalUrl,
          ogImage: product.ogImageAssetId,
          images: product.images,
          videos: product.videos,
          translations: product.translations,
        };
      }),
      ...categories.flatMap((item) =>
        subject('category', 'cat', item, item.effective_visibility ? everywhere : nowhere, {
          path: item.slug_path,
          vars: { parent: item.parent?.name ?? '' },
          image: item.background_image,
        }),
      ),
      ...collections.flatMap((item) =>
        subject('collection', 'col', item, collectionChannels(item), {
          image: item.background_image,
        }),
      ),
      ...brands.flatMap((item) =>
        subject('brand', 'brd', item, item.is_visible ? everywhere : nowhere),
      ),
    ];
  }

  /** Adds where the products are visible that are linked but not published. */
  async function loadLinkedProducts(
    environmentId: string,
    ids: Iterable<string>,
    subjects: readonly Subject[],
    targets: Targets,
  ) {
    for (const subject of subjects) {
      if (subject.entityType !== 'product') continue;
      targets.set(`product:${subject.entityId}`, {
        channels: subject.channels,
        noindex: subject.noindex,
      });
    }
    const missing = [...new Set(ids)].filter((id) => !targets.has(`product:${id}`));
    for (const id of await deps.seoProducts.existing(environmentId, missing)) {
      targets.set(`product:${id}`, { channels: new Set(), noindex: false });
    }
  }

  /**
   * Asks the route resolution (§8.4.3) for the addresses of the store, once per address and
   * channel. What the storefront may serve itself is not known here: the list of a page type
   * (`/blog`), the extra URLs of the sitemap and the reserved roots count as open.
   */
  async function pathChecker(
    environmentId: string,
    settings: Settings,
    stores: readonly AuditChannel[],
    context: OperationContext,
  ): Promise<CheckPath> {
    const types = await db
      .select({
        prefix: schema.pageType.url_prefix,
        translations: schema.pageType.url_prefix_translations,
      })
      .from(schema.pageType)
      .where(eq(schema.pageType.environment_id, environmentId));
    const locales = new Set(
      stores.flatMap((channel) =>
        [channel.defaultLocale, ...channel.locales].map((locale) => locale.toLowerCase()),
      ),
    );
    const { default: shared, channels } = settings.sitemap_config;
    const open = new Set([
      '/',
      ...[...RESERVED_ROOT_SEGMENTS].map((segment) => `/${segment}`),
      ...types.flatMap(({ prefix, translations }) =>
        [prefix, ...Object.values(translations)].flatMap((value) => (value ? [`/${value}`] : [])),
      ),
      ...[shared, ...Object.values(channels ?? {})].flatMap((level) =>
        (level?.custom_urls ?? []).map(({ path }) => path),
      ),
    ]);
    // What the storefront read says about caching is not part of this answer.
    const asked = { ...context, response: { append: () => undefined } };
    const known = new Map<string, Promise<PathProblem['reason'] | null>>();
    const seen = new Set<string>();
    return async (path, shown) => {
      // `/sr/blog` is the list in another language.
      const [, head = '', ...rest] = path.split('/');
      const plainPath = locales.has(head.toLowerCase()) ? `/${rest.join('/')}` : path;
      if (open.has(path) || open.has(plainPath)) return [];
      if (!seen.has(path) && seen.size >= MAX_PATHS) return [];
      seen.add(path);
      const problems: { channelId: string; reason: PathProblem['reason'] }[] = [];
      for (const channelId of shown) {
        const key = `${channelId}:${path}`;
        let state = known.get(key);
        if (state === undefined) {
          state = resolveRoute({ path, channel: encodePublicId('chn', channelId) }, asked).then(
            ({ type }) => (type === 'not_found' || type === 'gone' ? type : null),
          );
          known.set(key, state);
        }
        const reason = await state;
        if (reason !== null) problems.push({ channelId, reason });
      }
      const [one] = problems;
      // Open nowhere is one problem, not one per channel.
      return one !== undefined && problems.length === shown.size
        ? [{ channelId: null, reason: one.reason }]
        : problems;
    };
  }

  /**
   * Links and canonical URLs written as an address that opens nothing. A warning when it is not
   * found, because the page may be the storefront's own; an error when it was removed (410).
   */
  async function pathIssues(
    links: readonly PathLink[],
    subjects: readonly Subject[],
    hosts: ReadonlySet<string>,
    check: CheckPath,
  ): Promise<Found[]> {
    const found: Found[] = [];
    const at = (subject: Subject) => ({
      entityType: subject.entityType,
      entityId: subject.entityId,
      label: subject.name.slice(0, 255),
    });
    for (const { subject, path, blockId } of links) {
      for (const { channelId, reason } of await check(path, subject.channels)) {
        found.push({
          ...at(subject),
          code: 'BROKEN_INTERNAL_LINK',
          severity: reason === 'gone' ? 'error' : 'warning',
          channelId,
          details: { link: path, reason, block_id: blockId },
          detailKey: path,
        });
      }
    }
    for (const subject of subjects) {
      const path = subject.canonical === null ? null : internalPath(subject.canonical, hosts);
      if (path === null) continue;
      for (const { channelId, reason } of await check(path, subject.channels)) {
        found.push({
          ...at(subject),
          code: 'CANONICAL_INVALID',
          severity: 'warning',
          channelId,
          details: { url: subject.canonical, reason },
        });
      }
    }
    return found;
  }

  /** `REFERENCE_TO_UNPUBLISHED`: attributes of products and pages that name a hidden item. */
  function referenceIssues(
    references: Awaited<ReturnType<typeof loadReferences>>,
    subjects: readonly Subject[],
    targets: Targets,
  ): Found[] {
    const byId = new Map(subjects.map((subject) => [subject.entityId, subject]));
    return references.flatMap(({ ownerId, attribute, entity, id }): Found[] => {
      const subject = byId.get(ownerId);
      const prefix = ENTITY_PREFIX[entity as EntityType];
      if (subject === undefined || prefix === undefined) return [];
      const target = targets.get(`${entity}:${id}`)?.channels ?? new Set<string>();
      return hiddenIn(subject.channels, target).map((channelId) => ({
        code: 'REFERENCE_TO_UNPUBLISHED',
        severity: 'warning',
        entityType: subject.entityType,
        entityId: subject.entityId,
        label: subject.name.slice(0, 255),
        channelId,
        details: { attribute, target: `entity:${entity}/${encodePublicId(prefix, id)}` },
        detailKey: `${attribute}:${id}`,
      }));
    });
  }

  async function loadReferences(subjects: readonly Subject[]) {
    const out: Awaited<ReturnType<ContentDependencies['attributes']['references']>> = [];
    for (const kind of ['product', 'page'] as const) {
      const ids = subjects.filter(({ entityType }) => entityType === kind).map((s) => s.entityId);
      for (let from = 0; from < ids.length; from += 500) {
        out.push(...(await deps.attributes.references(kind, ids.slice(from, from + 500))));
      }
    }
    return out;
  }

  /** Links in descriptions and page content: to nothing, or to what the shopper cannot open. */
  async function linkIssues(
    links: readonly ContentLink[],
    targets: Targets,
    context: OperationContext,
  ): Promise<Found[]> {
    const found: Found[] = [];
    const known = new Map<string, boolean>();
    for (const link of links) {
      const { subject } = link;
      const target = targets.get(link.key);
      const details = { link: `entity:${link.type}/${link.publicId}`, block_id: link.blockId };
      const at = {
        entityType: subject.entityType,
        entityId: subject.entityId,
        label: subject.name.slice(0, 255),
        details,
        detailKey: `${link.type}:${link.publicId}`,
      };
      if (target) {
        for (const channelId of hiddenIn(subject.channels, target.channels)) {
          found.push({ ...at, code: 'LINK_TO_UNPUBLISHED', severity: 'warning', channelId });
        }
        continue;
      }
      // A page that is not in the map is gone; other kinds are asked for.
      let ok = known.get(link.key);
      if (ok === undefined) {
        ok = link.type !== 'page' && (await exists(link.type, link.publicId, context));
        known.set(link.key, ok);
      }
      if (!ok) found.push({ ...at, code: 'BROKEN_INTERNAL_LINK', severity: 'error' });
    }
    return found;
  }

  async function menuItems(environmentId: string) {
    return db
      .select({ item: schema.menuItem, menu: schema.menu })
      .from(schema.menuItem)
      .innerJoin(schema.menu, eq(schema.menu.id, schema.menuItem.menu_id))
      .where(
        and(
          eq(schema.menuItem.environment_id, environmentId),
          eq(schema.menuItem.is_visible, true),
        ),
      );
  }

  /** Menu items whose target is gone, not visible where the menu is, or hidden from search. */
  async function menuIssues(
    rows: Awaited<ReturnType<typeof menuItems>>,
    channels: readonly AuditChannel[],
    targets: Targets,
    hosts: ReadonlySet<string>,
    check: CheckPath,
  ): Promise<Found[]> {
    const issues = async ({ item, menu }: (typeof rows)[number]): Promise<Found[]> => {
      const type = item.link_type;
      const shown = new Set(
        channels
          .map((channel) => channel.id)
          .filter((channel) =>
            [menu, item].every(
              (row) => row.channel_visibility === 'all' || row.channel_ids.includes(channel),
            ),
          ),
      );
      if (type === 'url') {
        const path = item.url === null ? null : internalPath(item.url, hosts);
        if (path === null) return [];
        return (await check(path, shown)).map(({ channelId, reason }) => ({
          code: 'BROKEN_INTERNAL_LINK',
          severity: reason === 'gone' ? 'error' : 'warning',
          entityType: 'menu_item',
          entityId: item.id,
          label: item.name,
          channelId,
          details: { menu: encodePublicId('mnu', menu.id), link: path, reason },
          detailKey: path,
        }));
      }
      if (!(type in TARGETS)) return [];
      const id = item[TARGETS[type as TargetType].column];
      if (id === null) return [];
      const at = {
        entityType: 'menu_item' as const,
        entityId: item.id,
        label: item.name,
        details: {
          menu: encodePublicId('mnu', menu.id),
          target: `entity:${type}/${encodePublicId(TARGETS[type as TargetType].prefix, id)}`,
        },
      };
      const target = targets.get(`${type}:${id}`);
      if (!target) return [{ ...at, code: 'BROKEN_INTERNAL_LINK', severity: 'error' }];
      return [
        ...hiddenIn(shown, target.channels).map((channelId): Found => ({
          ...at,
          code: 'MENU_ITEM_UNPUBLISHED_TARGET',
          severity: 'warning',
          channelId,
        })),
        ...(target.noindex
          ? [{ ...at, code: 'NOINDEX_IN_MENU', severity: 'info' } satisfies Found]
          : []),
      ];
    };
    const found: Found[] = [];
    for (const row of rows) found.push(...(await issues(row)));
    return found;
  }

  /** The files the checks need: size of sharing images, alt texts and external videos. */
  async function loadAssets(subjects: readonly Subject[]): Promise<Map<string, AuditAsset>> {
    const ids = [
      ...new Set(
        subjects.flatMap((subject) => [
          ...(subject.ogImage ? [subject.ogImage] : []),
          ...subject.images.map((image) => image.assetId),
          ...subject.videos,
        ]),
      ),
    ];
    const assets = new Map<string, AuditAsset>();
    for (let from = 0; from < ids.length; from += 1000) {
      const rows = await db
        .select({
          id: schema.asset.id,
          alt: schema.asset.alt,
          width: schema.asset.width,
          height: schema.asset.height,
          external_status: schema.asset.external_status,
        })
        .from(schema.asset)
        .where(inArray(schema.asset.id, ids.slice(from, from + 1000)));
      for (const row of rows) assets.set(row.id, row);
    }
    return assets;
  }

  /** `ROBOTS_BLOCKS_SITEMAP_URLS`: a published item whose address the channel's robots.txt closes. */
  async function robotsIssues(
    subjects: readonly Subject[],
    channels: readonly AuditChannel[],
    settings: Settings,
    environmentId: string,
    context: OperationContext,
  ): Promise<Found[]> {
    if (environmentOf(context).kind !== 'production') return [];
    const found: Found[] = [];
    for (const channel of channels) {
      const config = effectiveSitemapConfig(settings.sitemap_config, channel.slug);
      if (!config.enabled) continue;
      const rules = robotsRules(
        renderRobots(
          true,
          { sitemapIndexUrl: '', storefrontUrl: '' },
          { text: settings.robots_txt[channel.slug] ?? settings.robots_txt['default'] },
        ),
      );
      if (!rules.some((rule) => !rule.allow)) continue;
      const urls = await channelUrls(handlers, context, channel.id);
      const blocked = subjects.flatMap((subject) => {
        const type = subject.type as keyof typeof config.types;
        if (subject.noindex || !subject.channels.has(channel.id) || !config.types[type].enabled) {
          return [];
        }
        const { path } = urls.of(
          subject.type as Exclude<typeof subject.type, 'home'>,
          { slug: subject.slug, path: subject.path, id: subject.publicId },
          channel.defaultLocale,
        );
        if (config.excludePaths.some((pattern) => pattern.test(path))) return [];
        const rule = blockingRule(rules, path);
        return rule === null ? [] : [{ path, rule }];
      });
      if (blocked.length === 0) continue;
      found.push({
        code: 'ROBOTS_BLOCKS_SITEMAP_URLS',
        severity: 'error',
        entityType: 'seo_settings',
        entityId: environmentId,
        label: 'seo_settings',
        channelId: channel.id,
        details: {
          count: blocked.length,
          rules: [...new Set(blocked.map((entry) => entry.rule))].slice(0, 20),
          paths: blocked.slice(0, 5).map((entry) => entry.path),
        },
      });
    }
    return found;
  }

  async function redirectIssues(
    environmentId: string,
    channels: readonly AuditChannel[],
    check: CheckPath,
    context: OperationContext,
  ): Promise<Found[]> {
    const rows = await db
      .select()
      .from(schema.urlRedirect)
      .where(eq(schema.urlRedirect.environment_id, environmentId));
    const sources = new Set(
      rows
        .filter((row) => row.is_enabled && row.match_type === 'exact')
        .map((row) => row.source_path_normalized),
    );
    const cutoff = Date.now() - UNUSED_DAYS * 24 * 3_600_000;
    const found: Found[] = [];
    for (const row of rows) {
      const at = (
        code: SeoAuditCode,
        severity: Severity,
        details: Record<string, unknown>,
        channelId: string | null = null,
      ) =>
        found.push({
          code,
          severity,
          channelId,
          entityType: 'url_redirect',
          entityId: row.id,
          label: row.source_path.slice(0, 255),
          details,
        });
      if (row.is_enabled && row.target_type === 'path' && row.target_path) {
        const target = row.target_path.split('?')[0]?.toLowerCase().replace(/\/+$/, '') || '/';
        if (sources.has(target))
          at('REDIRECT_TARGET_NOT_FOUND', 'error', { target: row.target_path, reason: 'chain' });
        // The target of a prefix or pattern depends on the address that was asked for.
        else if (row.match_type === 'exact') {
          const path = internalPath(row.target_path, new Set());
          const shown = new Set(
            channels
              .map(({ id }) => id)
              .filter((id) => row.channel_id === null || row.channel_id === id),
          );
          for (const { channelId, reason } of path === null ? [] : await check(path, shown)) {
            at(
              'REDIRECT_TARGET_NOT_FOUND',
              reason === 'gone' ? 'error' : 'warning',
              { target: row.target_path, reason },
              channelId,
            );
          }
        }
      }
      if (
        row.is_enabled &&
        row.target_type === 'entity' &&
        row.target_entity_type &&
        row.target_entity_id
      ) {
        const prefix = ENTITY_PREFIX[row.target_entity_type as EntityType];
        const ok =
          row.target_entity_type === 'page'
            ? (
                await db
                  .select({ id: schema.page.id })
                  .from(schema.page)
                  .where(
                    and(eq(schema.page.id, row.target_entity_id), isNull(schema.page.deleted_at)),
                  )
                  .limit(1)
              ).length > 0
            : !prefix ||
              (await exists(
                row.target_entity_type,
                encodePublicId(prefix, row.target_entity_id),
                context,
              ));
        if (!ok)
          at('REDIRECT_TARGET_NOT_FOUND', 'error', {
            target: `entity:${row.target_entity_type}`,
            reason: 'not_found',
          });
      }
      const idle = row.last_hit_at ? row.last_hit_at.getTime() < cutoff : true;
      if (row.created_at.getTime() < cutoff && idle)
        at('REDIRECT_UNUSED', 'info', { hit_count: row.hit_count });
    }
    return found;
  }

  async function run(
    environmentId: string,
    trigger: RunRow['trigger'],
    context: OperationContext,
    scope: SeoAuditScope = {},
  ): Promise<RunRow> {
    const unknown =
      scope.channels?.findIndex((id) => decodePublicId('chn', id) === undefined) ?? -1;
    if (unknown >= 0) {
      throw new ApiError({
        code: 'INVALID_REFERENCE',
        field: `scope.channels[${String(unknown)}]`,
        details: { reference_type: 'channel' },
      });
    }
    const running = await db
      .select({ id: schema.seoAuditRun.id })
      .from(schema.seoAuditRun)
      .where(
        and(
          eq(schema.seoAuditRun.environment_id, environmentId),
          eq(schema.seoAuditRun.status, 'running'),
          sql`${schema.seoAuditRun.started_at} > now() - interval '15 minutes'`,
        ),
      )
      .limit(1);
    if (running.length > 0) throw new ApiError({ code: 'CONFLICT' });
    const actor = context.principal.actor;
    const startedAt = new Date();
    const [created] = await db
      .insert(schema.seoAuditRun)
      .values({
        environment_id: environmentId,
        trigger,
        scope,
        status: 'running',
        started_at: startedAt,
        created_by_type: actor.type as RunRow['created_by_type'],
        created_by_id: actor.id,
      })
      .returning();
    const runRow = created as RunRow;
    const loaded = await loadSeoSettings(environmentId);
    const settings = presentSeoSettings(loaded);
    const storeName = settings.organization.name ?? '';
    const limits = thresholdsOf(settings.audit_config);
    const channels = await auditChannels(context);
    const hosts = new Set(channels.flatMap((channel) => hostOf(channel.baseUrl) ?? []));
    const targets: Targets = new Map();
    const audited = [
      ...(await loadPages(environmentId, channels, targets)),
      ...(await loadCatalog(environmentId, channels, targets, context)),
    ].map((subject) => ({ subject, content: contentOf(subject, hosts) }));
    const links = audited.flatMap(({ content }) => content.links);
    const subjects = audited.map(({ subject, content }) => ({
      ...subject,
      images: [...subject.images, ...content.images],
      videos: [...subject.videos, ...content.videos],
    }));
    const menus = await menuItems(environmentId);
    const references = await loadReferences(subjects);
    await loadLinkedProducts(
      environmentId,
      [
        ...links.flatMap((link) =>
          link.type === 'product' ? (decodePublicId('prd', link.publicId) ?? []) : [],
        ),
        ...menus.flatMap(({ item }) => item.product_id ?? []),
        ...references.flatMap(({ entity, id }) => (entity === 'product' ? [id] : [])),
      ],
      subjects,
      targets,
    );
    const assets = await loadAssets(subjects);
    const check = await pathChecker(environmentId, settings, channels, context);
    const found: Found[] = [
      ...subjects.flatMap((subject) => [
        ...entityChecks(subject, settings, storeName, limits),
        ...assetChecks(subject, assets, limits),
        ...translationChecks(subject, channels),
        ...canonicalCheck(subject, hosts),
      ]),
      ...duplicates(subjects, settings, storeName),
      ...(await linkIssues(links, targets, context)),
      ...(await pathIssues(
        audited.flatMap(({ content }) => content.paths),
        subjects,
        hosts,
        check,
      )),
      ...referenceIssues(references, subjects, targets),
      ...(await menuIssues(menus, channels, targets, hosts, check)),
      ...(await redirectIssues(environmentId, channels, check, context)),
      ...(await robotsIssues(subjects, channels, settings, environmentId, context)),
    ];
    if (!settings.organization.name || !settings.organization.logo_asset_id) {
      found.push({
        code: 'MISSING_ORGANIZATION_DATA',
        severity: 'info',
        entityType: 'seo_settings',
        entityId: environmentId,
        label: 'seo_settings',
        details: {
          missing: [
            ...(settings.organization.name ? [] : ['name']),
            ...(settings.organization.logo_asset_id ? [] : ['logo']),
          ],
        },
      });
    }
    const disabled = new Set<string>(settings.audit_config.disabled_checks);
    const byFingerprint = new Map<string, Found>();
    for (const issue of found) {
      if (disabled.has(issue.code) || !inScope(scope, issue)) continue;
      const fingerprint = md5(
        [
          issue.code,
          issue.entityType,
          issue.entityId,
          issue.channelId ?? '',
          issue.locale ?? '',
          issue.detailKey ?? '',
        ].join('|'),
      );
      if (!byFingerprint.has(fingerprint)) byFingerprint.set(fingerprint, issue);
    }
    const issues = [...byFingerprint.values()];
    const rows = [...byFingerprint].map(([fingerprint, issue]) => ({
      id: newId(),
      fingerprint,
      code: issue.code,
      severity: issue.severity,
      entity_type: issue.entityType,
      entity_id: issue.entityId,
      entity_label: issue.label,
      channel_id: issue.channelId ?? null,
      locale: issue.locale ?? null,
      details: issue.details,
      details_hash: md5(JSON.stringify(issue.details)),
    }));
    let added = 0;
    for (let from = 0; from < rows.length; from += WRITE_BATCH) {
      // An ignored issue stays ignored while its details are the same; otherwise it (re)opens.
      const result = await db.execute<{ inserted: boolean }>(sql`
        insert into seo_audit_issue (id, environment_id, fingerprint, code, severity, entity_type,
          entity_id, entity_label, channel_id, locale, details, details_hash, status,
          first_seen_run_id, last_seen_run_id, first_seen_at, last_seen_at)
        select r.id, ${environmentId}::uuid, r.fingerprint, r.code, r.severity, r.entity_type,
               r.entity_id, r.entity_label, r.channel_id, r.locale, r.details, r.details_hash,
               'open', ${runRow.id}::uuid, ${runRow.id}::uuid, ${startedAt}, ${startedAt}
          from jsonb_to_recordset(${JSON.stringify(rows.slice(from, from + WRITE_BATCH))}::jsonb)
            as r(id uuid, fingerprint text, code text, severity text, entity_type text,
                 entity_id uuid, entity_label text, channel_id uuid, locale text, details jsonb,
                 details_hash text)
        on conflict (environment_id, fingerprint) do update set
          severity = excluded.severity,
          entity_label = excluded.entity_label,
          details = excluded.details,
          details_hash = excluded.details_hash,
          last_seen_run_id = excluded.last_seen_run_id,
          last_seen_at = excluded.last_seen_at,
          resolved_at = null,
          status = case
            when seo_audit_issue.status = 'ignored'
              and seo_audit_issue.details_hash = excluded.details_hash then 'ignored'
            else 'open' end,
          ignored_reason = case
            when seo_audit_issue.status = 'ignored'
              and seo_audit_issue.details_hash = excluded.details_hash
              then seo_audit_issue.ignored_reason
            else null end
        returning (xmax = 0) as inserted`);
      added += result.rows.filter((row) => row.inserted).length;
    }
    const resolved = await db.execute<{ id: string }>(sql`
      update seo_audit_issue set status = 'resolved', resolved_at = now()
      where environment_id = ${environmentId} and status <> 'resolved'
        and last_seen_run_id <> ${runRow.id} and ${scopeWhere(scope)}
      returning id`);

    const count = (severity: Severity) =>
      issues.filter((issue) => issue.severity === severity).length;
    const byCode: Record<string, number> = {};
    for (const issue of issues) byCode[issue.code] = (byCode[issue.code] ?? 0) + 1;
    const checked = subjects.filter(
      ({ entityType }) => scope.entity_types?.includes(entityType) ?? true,
    ).length;
    const errors = count('error');
    const warnings = count('warning');
    const score = Math.max(
      0,
      Math.min(100, Math.round(100 * (1 - (errors * 5 + warnings) / Math.max(1, checked * 2)))),
    );
    const summary = {
      error: errors,
      warning: warnings,
      info: count('info'),
      by_code: byCode,
      new: added,
      resolved: resolved.rows.length,
      entities_checked: checked,
      score,
    };
    const [finished] = await db
      .update(schema.seoAuditRun)
      .set({
        status: 'completed',
        finished_at: new Date(),
        progress: { entities_total: checked, entities_done: checked },
        summary,
      })
      .where(eq(schema.seoAuditRun.id, runRow.id))
      .returning();
    await db.execute(sql`
      delete from seo_audit_run where environment_id = ${environmentId} and id in (
        select id from seo_audit_run where environment_id = ${environmentId}
        order by created_at desc offset ${KEEP_RUNS})
        and id not in (select first_seen_run_id from seo_audit_issue where environment_id = ${environmentId})
        and id not in (select last_seen_run_id from seo_audit_issue where environment_id = ${environmentId})`);
    await emit(context, 'seo.audit_completed', runRow.id, {
      run_id: encodePublicId('sar', runRow.id),
      trigger,
      summary,
    });
    return finished as RunRow;
  }

  async function setStatus(
    ids: readonly string[],
    to: 'ignored' | 'open',
    reason: string | null,
    context: OperationContext,
  ): Promise<number> {
    const environment = environmentOf(context);
    const uuids = ids.flatMap((id) => {
      const uuid = decodePublicId('sai', id);
      return uuid ? [uuid] : [];
    });
    if (uuids.length === 0) return 0;
    const actor = context.principal.actor;
    const rows = await db
      .update(schema.seoAuditIssue)
      .set(
        to === 'ignored'
          ? {
              status: 'ignored',
              ignored_reason: reason,
              ignored_by_type: actor.type,
              ignored_by_id: actor.id,
            }
          : { status: 'open', ignored_reason: null, ignored_by_type: null, ignored_by_id: null },
      )
      .where(
        and(
          eq(schema.seoAuditIssue.environment_id, environment.id),
          inArray(schema.seoAuditIssue.id, uuids),
          eq(schema.seoAuditIssue.status, to === 'ignored' ? 'open' : 'ignored'),
        ),
      )
      .returning({ id: schema.seoAuditIssue.id });
    return rows.length;
  }

  /** Nightly: one run of the environment the job is in (§8.9.1 `schedule`). */
  async function scheduled(environment: Environment): Promise<void> {
    await run(environment.id, 'schedule', {
      ...jobContext(environment),
      cursors: createCursorCodec('seo-audit'),
    });
  }

  return {
    scheduled,

    run: (async (input, context) => {
      const environment = environmentOf(context);
      const row = await run(environment.id, 'manual', context, input.scope);
      await writeAudit(deps.audit, context, {
        operation: 'seo_audit.run',
        action: 'execute',
        resource: { type: 'seo_audit_run', id: row.id },
        after: row,
      });
      return presentRun(row);
    }) satisfies OperationHandler<typeof seoAuditRunOp>,

    runs: (async (input, context) => {
      const environment = environmentOf(context);
      const rows = await db
        .select()
        .from(schema.seoAuditRun)
        .where(eq(schema.seoAuditRun.environment_id, environment.id))
        .orderBy(sql`created_at desc`)
        .limit(input.first ?? 10);
      return { items: rows.map(presentRun) };
    }) satisfies OperationHandler<typeof seoAuditRuns>,

    issues: (async (input, context) => {
      const environment = environmentOf(context);
      const list = resolveList(input, LIST_SPEC);
      const cursorQuery = {
        op: 'seo_audit.issues',
        filter: input.filter ?? null,
        search: list.search,
        sort: list.sort,
        entity: input.entity ?? null,
      };
      const where = sql`${issueWhere(environment.id, list)} and ${ofEntity(input.entity)}`;
      if (input.group_by === 'code') {
        const grouped = await db.execute<{ code: SeoAuditCode; severity: Severity; count: number }>(
          sql`select code, severity, count(*)::int as count from seo_audit_issue where ${where}
            group by code, severity order by ${SEVERITY_RANK}, count(*) desc, code`,
        );
        return {
          items: [],
          page_info: {
            has_next_page: false,
            has_previous_page: false,
            start_cursor: null,
            end_cursor: null,
          },
          groups: grouped.rows,
        };
      }
      const after = list.after ? context.cursors.verify(list.after, cursorQuery) : undefined;
      const found = await db.execute<IssueRow & { severity_rank: number }>(sql`
        select * from (select *, ${SEVERITY_RANK} as severity_rank from seo_audit_issue) issue
        where ${where} and ${after ? keysetWhere(list.sort, after, SORT_COLUMNS) : sql`true`}
        order by ${orderBy(list.sort, SORT_COLUMNS)} limit ${list.first + 1}`);
      const rows = found.rows.map((row) => ({ ...row, severity: row.severity_rank }));
      const page = buildPage(rows, list, cursorQuery, context.cursors);
      let total: number | undefined;
      if (list.includeTotal) {
        const counted = await db.execute<{ n: string }>(
          sql`select count(*)::text as n from seo_audit_issue where ${where}`,
        );
        total = Number(counted.rows[0]?.n ?? 0);
      }
      const byId = new Map(found.rows.map((row) => [row.id, row]));
      return {
        items: page.items.map((row) => presentIssue(byId.get(row.id) as IssueRow)),
        page_info: page.page_info,
        ...(total === undefined ? {} : { total_count: total }),
      };
    }) satisfies OperationHandler<typeof seoAuditIssues>,

    export: (async (input, context) => {
      const environment = environmentOf(context);
      const list = resolveList({ ...input, first: 1 }, LIST_SPEC);
      const found = await db.execute<IssueRow>(sql`
        select * from seo_audit_issue where ${issueWhere(environment.id, list)}
        order by ${SEVERITY_RANK}, code, entity_label, id limit ${MAX_SEO_AUDIT_EXPORT}`);
      const channels = new Map(
        (await listAll(handlers, channelList, context)).map((channel) => [
          channel.id,
          channel.slug,
        ]),
      );
      const lines = found.rows
        .map(presentIssue)
        .map((issue) =>
          csvLine([
            issue.code,
            issue.severity,
            issue.status,
            issue.entity.type,
            issue.entity.id,
            issue.entity.label,
            issue.channel_id === null ? null : (channels.get(issue.channel_id) ?? issue.channel_id),
            issue.locale,
            JSON.stringify(issue.details),
            issue.ignored_reason,
            issue.first_seen_at,
            issue.last_seen_at,
          ]),
        );
      return {
        filename: 'seo-audit.csv',
        content_type: 'text/csv' as const,
        rows: lines.length,
        content: csvLine(EXPORT_COLUMNS) + lines.join(''),
      };
    }) satisfies OperationHandler<typeof seoAuditExport>,

    ignore: (async (input, context) => ({
      count: await setStatus(input.issue_ids, 'ignored', input.reason ?? null, context),
    })) satisfies OperationHandler<typeof seoAuditIgnore>,

    unignore: (async (input, context) => ({
      count: await setStatus(input.issue_ids, 'open', null, context),
    })) satisfies OperationHandler<typeof seoAuditUnignore>,
  };
}
