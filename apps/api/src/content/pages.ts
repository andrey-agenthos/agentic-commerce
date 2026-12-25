import { createHash } from 'node:crypto';
import {
  ApiError,
  decodePublicId,
  encodePublicId,
  type Page,
  type PageState,
  type PageTranslation,
  type PageType,
} from '@commerce/contracts';
import { and, db, eq, inArray, isNull, schema, sql } from '@commerce/db';
import { notFound } from '../attributes/support.js';
import { assignedToPages, translatedTexts } from './page-attributes.js';
import { assignedRows, presentAssignment, presentRoles } from './page-type-attributes.js';
import type { PageAttributes } from './ports.js';

// F21 page types and pages (slice F21.3, MVP part): lookups, paths, computed state, presentation.

export type PageRow = schema.PageRow;
export type PageTypeRow = schema.PageTypeRow;
type TranslationRow = schema.PageTranslationRow;

export const ptp = (id: string) => encodePublicId('ptp', id);
export const pag = (id: string) => encodePublicId('pag', id);
const chn = (id: string) => encodePublicId('chn', id);
const ast = (id: string | null) => (id === null ? null : encodePublicId('ast', id));
const iso = (value: Date | string | null) =>
  value === null ? null : new Date(value).toISOString();

/**
 * First path segments of the other default URL patterns (§8.3.1) and the system paths
 * (BR-F21-46): a root page (empty `url_prefix`) may not take them as its slug (BR-F21-06,
 * SLUG_RESERVED). F21.4 computes them from `seo_settings.url_patterns`.
 */
export const RESERVED_ROOT_SEGMENTS: ReadonlySet<string> = new Set([
  'products',
  'c',
  'categories',
  'collections',
  'brands',
  'search',
  'robots.txt',
  'sitemap.xml',
  '.well-known',
]);

/** BR-F21-10: pages nest at most this deep. */
export const MAX_PAGE_DEPTH = 5;

/** `ptp_…` or `slug:<slug>` → the row (NOT_FOUND otherwise). */
export async function findPageType(
  environmentId: string,
  ref: string,
  options: { lock?: boolean; field?: string } = {},
): Promise<PageTypeRow> {
  let where;
  if (ref.startsWith('slug:')) where = eq(schema.pageType.slug, ref.slice(5));
  else {
    const id = decodePublicId('ptp', ref);
    if (id === undefined) throw notFound(options.field);
    where = eq(schema.pageType.id, id);
  }
  const query = db
    .select()
    .from(schema.pageType)
    .where(and(eq(schema.pageType.environment_id, environmentId), where))
    .limit(1);
  const [row] = await (options.lock ? query.for('update') : query);
  if (!row) throw notFound(options.field);
  return row;
}

/** `pag_…`, `slug:<slug>` or `ext:<ref>` → the row; trashed pages only by id. */
export async function findPage(
  environmentId: string,
  ref: string,
  options: { lock?: boolean; field?: string; trashed?: 'include' | 'only' } = {},
): Promise<PageRow> {
  let where;
  let byId = false;
  if (ref.startsWith('slug:')) where = eq(schema.page.slug, ref.slice(5));
  else if (ref.startsWith('ext:')) where = eq(schema.page.external_reference, ref.slice(4));
  else {
    const id = decodePublicId('pag', ref);
    if (id === undefined) throw notFound(options.field);
    where = eq(schema.page.id, id);
    byId = true;
  }
  const trashed =
    options.trashed === 'only'
      ? sql`${schema.page.deleted_at} is not null`
      : options.trashed === 'include' && byId
        ? sql`true`
        : isNull(schema.page.deleted_at);
  const query = db
    .select()
    .from(schema.page)
    .where(and(eq(schema.page.environment_id, environmentId), where, trashed))
    .limit(1);
  const [row] = await (options.lock ? query.for('update') : query);
  if (!row) throw notFound(options.field);
  return row;
}

/** The URL prefix of a page type in a locale (localized prefix when there is one). */
export function prefixOf(type: PageTypeRow, locale?: string): string | null {
  if (!type.is_routable || type.url_prefix === null) return null;
  if (locale !== undefined) {
    const localized = type.url_prefix_translations[locale];
    if (localized !== undefined) return localized;
  }
  return type.url_prefix;
}

/**
 * §8.3.1 default page pattern `/{page_type.url_prefix}/{path}`: the slugs of the parents come first
 * when the type has `nested_urls`; an empty prefix collapses (`/about`). Null when not routable.
 */
export function pagePath(
  type: PageTypeRow,
  slugs: readonly string[],
  locale?: string,
): string | null {
  const prefix = prefixOf(type, locale);
  if (prefix === null) return null;
  const path = type.nested_urls ? slugs : slugs.slice(-1);
  return `/${[prefix, ...path].filter((part) => part !== '').join('/')}`;
}

/** §7.1 computed state of a page at `now`. */
export function pageState(
  row: Pick<PageRow, 'status' | 'published_at' | 'unpublish_at' | 'deleted_at'>,
  now: Date,
): PageState {
  if (row.deleted_at !== null) return 'trashed';
  if (row.status === 'archived') return 'archived';
  if (row.status === 'draft') return 'draft';
  if (row.published_at !== null && new Date(row.published_at) > now) return 'scheduled';
  if (row.unpublish_at !== null && new Date(row.unpublish_at) <= now) return 'expired';
  return 'published';
}

/** BR-F21-07 without the locale part: the page is visible in the channel at `now`. */
export function isVisible(row: PageRow, channelId: string, now: Date): boolean {
  return (
    pageState(row, now) === 'published' &&
    (row.channel_visibility === 'all' || row.channel_ids.includes(channelId))
  );
}

/** sha256 of the default-locale fields a translation follows (§5.4 `source_hash`). */
export function pageSourceHash(row: PageRow): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        row.title,
        row.slug,
        row.content_plaintext,
        row.excerpt,
        row.seo_title,
        row.seo_description,
      ]),
    )
    .digest('hex');
}

/** The slugs from the root page down to the page (its own slug last). */
export async function slugChain(row: PageRow, locale?: string): Promise<string[]> {
  if (row.path_ids.length === 0) return [await slugIn(row, locale)];
  const parents = await db.select().from(schema.page).where(inArray(schema.page.id, row.path_ids));
  const byId = new Map(parents.map((p) => [p.id, p]));
  const slugs: string[] = [];
  for (const id of row.path_ids) {
    const parent = byId.get(id);
    if (parent) slugs.push(await slugIn(parent, locale));
  }
  slugs.push(await slugIn(row, locale));
  return slugs;
}

async function slugIn(row: PageRow, locale?: string): Promise<string> {
  if (locale === undefined) return row.slug;
  const [t] = await db
    .select({ slug: schema.pageTranslation.slug })
    .from(schema.pageTranslation)
    .where(
      and(
        eq(schema.pageTranslation.page_id, row.id),
        eq(schema.pageTranslation.locale, locale),
        eq(schema.pageTranslation.status, 'published'),
      ),
    )
    .limit(1);
  return t?.slug ?? row.slug;
}

export async function pageCounts(typeIds: readonly string[]): Promise<Map<string, number>> {
  if (typeIds.length === 0) return new Map();
  const rows = await db
    .select({ id: schema.page.page_type_id, n: sql<string>`count(*)::text` })
    .from(schema.page)
    .where(and(inArray(schema.page.page_type_id, [...typeIds]), isNull(schema.page.deleted_at)))
    .groupBy(schema.page.page_type_id);
  return new Map(rows.map((row) => [row.id, Number(row.n)]));
}

export async function presentPageTypes(rows: readonly PageTypeRow[]): Promise<PageType[]> {
  const counts = await pageCounts(rows.map((row) => row.id));
  const assigned = await assignedRows(rows.map((row) => row.id));
  return rows.map((row) => ({
    id: ptp(row.id),
    name: row.name,
    slug: row.slug,
    description: row.description,
    icon: row.icon,
    is_routable: row.is_routable,
    url_prefix: row.url_prefix,
    url_prefix_translations: row.url_prefix_translations,
    has_content: row.has_content,
    allowed_blocks: row.allowed_blocks,
    is_hierarchical: row.is_hierarchical,
    nested_urls: row.nested_urls,
    structured_data_type: row.structured_data_type,
    default_sort: row.default_sort,
    include_in_sitemap: row.include_in_sitemap,
    sitemap_priority: row.sitemap_priority,
    sitemap_changefreq: row.sitemap_changefreq,
    template_hint: row.template_hint,
    role_attribute_map: presentRoles(row.role_attribute_map, assigned.get(row.id) ?? []),
    attributes: (assigned.get(row.id) ?? []).map(presentAssignment),
    sort: row.sort,
    page_count: counts.get(row.id) ?? 0,
    metadata: row.metadata,
    version: row.version,
    created_at: new Date(row.created_at).toISOString(),
    updated_at: new Date(row.updated_at).toISOString(),
  }));
}

export function presentTranslation(
  row: TranslationRow,
  sourceHash: string,
  attributes: PageTranslation['attributes'],
): PageTranslation {
  return {
    locale: row.locale,
    title: row.title,
    slug: row.slug,
    content: row.content,
    excerpt: row.excerpt,
    seo_title: row.seo_title,
    seo_description: row.seo_description,
    attributes,
    status: row.status,
    translated_by: row.translated_by,
    is_outdated: row.source_hash !== sourceHash || attributes.some((text) => text.is_outdated),
    updated_at: new Date(row.updated_at).toISOString(),
  };
}

export async function presentPages(
  attributes: PageAttributes,
  rows: readonly PageRow[],
  warnings: Page['warnings'] = [],
  now = new Date(),
): Promise<Page[]> {
  if (rows.length === 0) return [];
  const typeIds = [...new Set(rows.map((row) => row.page_type_id))];
  const types = await db.select().from(schema.pageType).where(inArray(schema.pageType.id, typeIds));
  const typeById = new Map(types.map((type) => [type.id, type]));
  const translations = await db
    .select()
    .from(schema.pageTranslation)
    .where(
      inArray(
        schema.pageTranslation.page_id,
        rows.map((row) => row.id),
      ),
    )
    .orderBy(schema.pageTranslation.locale);
  const byPage = new Map<string, TranslationRow[]>();
  for (const t of translations) {
    const list = byPage.get(t.page_id) ?? [];
    list.push(t);
    byPage.set(t.page_id, list);
  }
  const assigned = await assignedToPages(attributes, rows);
  const texts = await translatedTexts(
    attributes,
    translations.map((t) => t.page_id),
  );
  const out: Page[] = [];
  for (const row of rows) {
    const type = typeById.get(row.page_type_id);
    if (!type) throw new ApiError({ code: 'INTERNAL' });
    const hash = pageSourceHash(row);
    out.push({
      id: pag(row.id),
      page_type: { id: ptp(type.id), slug: type.slug, name: type.name },
      title: row.title,
      slug: row.slug,
      path: pagePath(type, await slugChain(row)),
      content: row.content,
      excerpt: row.excerpt,
      word_count: row.word_count,
      status: row.status,
      state: pageState(row, now),
      published_at: iso(row.published_at),
      unpublish_at: iso(row.unpublish_at),
      first_published_at: iso(row.first_published_at),
      channel_visibility: row.channel_visibility,
      channel_ids: row.channel_ids.map(chn),
      parent_page_id: row.parent_page_id === null ? null : pag(row.parent_page_id),
      sort: row.sort,
      template: row.template,
      seo: {
        title: row.seo_title,
        description: row.seo_description,
        keywords: row.seo_keywords,
        og_image_asset_id: ast(row.og_image_asset_id),
        canonical_url: row.canonical_url,
        noindex: row.noindex,
        structured_data_overrides: row.structured_data_overrides,
      },
      external_reference: row.external_reference,
      attributes: assigned.get(row.id) ?? [],
      translations: (byPage.get(row.id) ?? []).map((t) =>
        presentTranslation(t, hash, texts(t.page_id, t.locale)),
      ),
      warnings,
      metadata: row.metadata,
      private_metadata: row.private_metadata,
      version: row.version,
      deleted_at: iso(row.deleted_at),
      created_at: new Date(row.created_at).toISOString(),
      updated_at: new Date(row.updated_at).toISOString(),
    });
  }
  return out;
}

/** The open issues of the SEO audit per page (§12.3); null until an audit has finished. */
export async function withSeoIssues(environmentId: string, pages: Page[]): Promise<Page[]> {
  if (pages.length === 0) return pages;
  const [audited] = await db
    .select({ id: schema.seoAuditRun.id })
    .from(schema.seoAuditRun)
    .where(
      and(
        eq(schema.seoAuditRun.environment_id, environmentId),
        eq(schema.seoAuditRun.status, 'completed'),
      ),
    )
    .limit(1);
  if (!audited) return pages.map((page) => ({ ...page, seo_issues: null }));
  const ids = pages.flatMap((page) => decodePublicId('pag', page.id) ?? []);
  const issue = schema.seoAuditIssue;
  const rows = await db
    .select({ id: issue.entity_id, severity: issue.severity, n: sql<string>`count(*)::text` })
    .from(issue)
    .where(
      and(
        eq(issue.environment_id, environmentId),
        eq(issue.entity_type, 'page'),
        eq(issue.status, 'open'),
        inArray(issue.entity_id, ids),
      ),
    )
    .groupBy(issue.entity_id, issue.severity);
  return pages.map((page) => {
    const counts = { error: 0, warning: 0, info: 0 };
    for (const row of rows) {
      if (pag(row.id) === page.id) counts[row.severity] = Number(row.n);
    }
    return { ...page, seo_issues: counts };
  });
}

/** §10.1 page snapshot: no translations, warnings or private metadata; big content dropped. */
export async function pageSnapshot(attributes: PageAttributes, row: PageRow) {
  const [presented] = await presentPages(attributes, [row]);
  if (!presented) throw new ApiError({ code: 'INTERNAL' });
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- left out of events
  const { translations: _t, warnings: _w, private_metadata: _p, ...rest } = presented;
  const size = JSON.stringify(rest.content ?? null).length;
  return size > 256 * 1024 ? { ...rest, content: null, content_truncated: true } : rest;
}
