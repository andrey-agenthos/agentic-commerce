import {
  ApiError,
  decodePublicId,
  encodePublicId,
  type PublicAsset,
  type StorefrontPage,
  type storefrontPageGet,
  StorefrontPageFilterSchema,
  type storefrontPageList,
  type storefrontPageTypeGet,
} from '@commerce/contracts';
import { and, db, eq, inArray, schema, sql } from '@commerce/db';
import { jsonInput } from '../attributes/storefront.js';
import { environmentOf } from '../attributes/support.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { resolveStorefrontChannel } from '../storefront/channel.js';
import { checkFilterable, filterableOf, heldBy, withAttributes } from './page-attributes.js';
import { pag, pagePath, prefixOf } from './pages.js';
import type { PageAttributes } from './ports.js';

// F21 §9.6 Storefront `page.get` / `page.list` (slice F21.3): only pages visible in the channel
// at request time exist (BR-F21-07); everything else is NOT_FOUND. Translation drafts fall back
// to the default-locale content.

type PageRow = schema.PageRow;
type PageTypeRow = schema.PageTypeRow;
type TranslationRow = schema.PageTranslationRow;

const notFound = () => new ApiError({ code: 'NOT_FOUND' });
const ast = (id: string | null) => (id === null ? null : encodePublicId('ast', id));

/** BR-F21-07 as SQL over `page p` for the channel at `now()`. */
export const VISIBLE = (channelId: string) => sql`p.deleted_at is null and p.status = 'published'
  and p.published_at <= now() and (p.unpublish_at is null or p.unpublish_at > now())
  and (p.channel_visibility = 'all' or ${channelId}::uuid = any(p.channel_ids))`;

async function publishedTranslations(pageIds: readonly string[]) {
  if (pageIds.length === 0) return new Map<string, TranslationRow[]>();
  const rows = await db
    .select()
    .from(schema.pageTranslation)
    .where(
      and(
        inArray(schema.pageTranslation.page_id, [...pageIds]),
        eq(schema.pageTranslation.status, 'published'),
      ),
    );
  const out = new Map<string, TranslationRow[]>();
  for (const row of rows) out.set(row.page_id, [...(out.get(row.page_id) ?? []), row]);
  return out;
}

/** The public shape in a locale; `withContent` false for list summaries. */
async function present(
  rows: readonly PageRow[],
  locale: string,
  defaultLocale: string,
  channelId: string,
  /** Pages above a previewed one may be drafts as well. */
  preview = false,
): Promise<StorefrontPage[]> {
  if (rows.length === 0) return [];
  const types = await db
    .select()
    .from(schema.pageType)
    .where(inArray(schema.pageType.id, [...new Set(rows.map((row) => row.page_type_id))]));
  const typeById = new Map(types.map((type) => [type.id, type]));
  const ancestors = [...new Set(rows.flatMap((row) => row.path_ids))];
  const parents: PageRow[] =
    ancestors.length === 0
      ? []
      : (
          await db.execute<PageRow>(sql`select p.* from page p
            where p.id in (${sql.join(
              ancestors.map((id) => sql`${id}::uuid`),
              sql`, `,
            )}) and ${preview ? sql`p.deleted_at is null` : VISIBLE(channelId)}`)
        ).rows;
  const parentById = new Map<string, PageRow>(parents.map((row) => [row.id, row]));
  const translations = await publishedTranslations([
    ...rows.map((row) => row.id),
    ...parentById.keys(),
  ]);
  const inLocale = (row: PageRow, wanted: string) =>
    wanted === defaultLocale
      ? undefined
      : (translations.get(row.id) ?? []).find((t) => t.locale === wanted);
  const slugsOf = (row: PageRow, wanted: string): string[] => [
    ...row.path_ids.map((id) => {
      const parent = parentById.get(id);
      return parent ? (inLocale(parent, wanted)?.slug ?? parent.slug) : '';
    }),
    inLocale(row, wanted)?.slug ?? row.slug,
  ];
  return rows.map((row) => {
    const type = typeById.get(row.page_type_id) as PageTypeRow;
    const t = inLocale(row, locale);
    const parent = row.parent_page_id === null ? undefined : parentById.get(row.parent_page_id);
    const alternateLocales = [
      defaultLocale,
      ...(translations.get(row.id) ?? [])
        .map((entry) => entry.locale)
        .filter((entry) => entry !== defaultLocale)
        .sort(),
    ];
    return {
      id: pag(row.id),
      page_type: { slug: type.slug, name: type.name, roles: {} },
      title: t?.title ?? row.title,
      slug: t?.slug ?? row.slug,
      path: pagePath(type, slugsOf(row, locale), locale),
      content: t?.content ?? row.content,
      excerpt: t?.excerpt ?? row.excerpt,
      locale,
      published_at: row.published_at === null ? null : new Date(row.published_at).toISOString(),
      updated_at: new Date(row.updated_at).toISOString(),
      parent: parent
        ? {
            id: pag(parent.id),
            title: inLocale(parent, locale)?.title ?? parent.title,
            slug: inLocale(parent, locale)?.slug ?? parent.slug,
          }
        : null,
      template: row.template ?? type.template_hint,
      seo: {
        title: t?.seo_title ?? row.seo_title,
        description: t?.seo_description ?? row.seo_description,
        keywords: row.seo_keywords,
        og_image_asset_id: ast(row.og_image_asset_id),
        canonical_url: row.canonical_url,
        noindex: row.noindex,
      },
      alternates: alternateLocales.map((entry) => ({
        locale: entry,
        slug: inLocale(row, entry)?.slug ?? row.slug,
        path: pagePath(type, slugsOf(row, entry), entry),
      })),
      // Filled, like the roles, by `storefront_page.get` and `.list` (`withAttributes`).
      attributes: [],
      metadata: row.metadata,
    };
  });
}

const dated = (row: PageRow): PageRow => ({
  ...row,
  created_at: new Date(row.created_at),
  updated_at: new Date(row.updated_at),
  published_at: row.published_at === null ? null : new Date(row.published_at),
  unpublish_at: row.unpublish_at === null ? null : new Date(row.unpublish_at),
});

/** Pages visible in the channel now, by raw id, as the public shape in the locale (F21.7 menus). */
export async function visiblePages(
  environmentId: string,
  ids: readonly string[],
  channel: { id: string; locale: string; defaultLocale: string },
): Promise<Map<string, StorefrontPage>> {
  if (ids.length === 0) return new Map();
  const found = await db.execute<PageRow>(sql`select p.* from page p
    where p.environment_id = ${environmentId} and p.id in (${sql.join(
      ids.map((id) => sql`${id}::uuid`),
      sql`, `,
    )}) and ${VISIBLE(channel.id)}`);
  const rows = found.rows.map(dated);
  const pages = await present(rows, channel.locale, channel.defaultLocale, channel.id);
  return new Map(rows.map((row, index) => [row.id, pages[index] as StorefrontPage]));
}

/**
 * §8.4.3 step 3 for pages: the visible page of a routable type whose path in the locale is
 * `path` (without locale prefix). The last segment is the slug (or a translated slug of any
 * locale); the full path decides, so a child page only answers under its parents.
 */
export async function visiblePageByPath(
  environmentId: string,
  path: string,
  channel: { id: string; locale: string; defaultLocale: string },
): Promise<{ page: StorefrontPage; matchedLocale: string } | null> {
  const clean = path.replace(/\/$/, '');
  const slug = decodeURIComponent(clean.split('/').pop() ?? '');
  if (slug === '') return null;
  const found = await db.execute<PageRow>(sql`select p.* from page p
    join page_type pt on pt.id = p.page_type_id
    where p.environment_id = ${environmentId} and pt.is_routable and ${VISIBLE(channel.id)}
      and (p.slug = ${slug} or exists (select 1 from page_translation t
        where t.page_id = p.id and t.slug = ${slug} and t.status = 'published'))
    limit 20`);
  const rows = found.rows.map(dated);
  if (rows.length === 0) return null;
  const pages = await present(rows, channel.locale, channel.defaultLocale, channel.id);
  for (const page of pages) {
    if (page.path === clean) return { page, matchedLocale: channel.locale };
  }
  // The path of another locale (a translated slug): the caller redirects to the locale's path.
  for (const page of pages) {
    const other = page.alternates.find((entry) => entry.path === clean);
    if (other) return { page, matchedLocale: other.locale };
  }
  return null;
}

/**
 * The ids of pages that belong in the channel's sitemap (F21.9): visible, of a routable page type
 * with `include_in_sitemap` (one of `types` when given), not `noindex`; by id, so sitemap files
 * keep their content.
 */
export async function sitemapPageIds(
  environmentId: string,
  channelId: string,
  types: readonly string[] | null,
): Promise<string[]> {
  if (types?.length === 0) return [];
  const found = await db.execute<{ id: string }>(sql`select p.id from page p
    join page_type pt on pt.id = p.page_type_id
    where p.environment_id = ${environmentId} and ${VISIBLE(channelId)}
      and pt.is_routable and pt.include_in_sitemap and not p.noindex
      ${
        types === null
          ? sql``
          : sql`and pt.id in (${sql.join(
              types.map((id) => sql`${id}::uuid`),
              sql`, `,
            )})`
      }
    order by p.id`);
  return found.rows.map((row) => row.id);
}

/** F21.11 extras of `storefront_page.get` (page-render.ts), injected to keep this file free of reads. */
export type PageExtrasRenderer = (
  page: StorefrontPage,
  channel: { id: string; locale: string; defaultLocale: string },
  environmentId: string,
  context: OperationContext,
  options: { html: boolean; assets: boolean },
) => Promise<{ content_html: string | null; assets: PublicAsset[] | null }>;

/** The page a preview token opens (page-preview.ts), injected like the extras. */
export type PreviewedPage = (
  environmentId: string,
  channelId: string,
  token: string,
) => Promise<PageRow>;

/** The public shape of a page that is not public yet. */
export async function previewPage(
  row: PageRow,
  channel: { id: string; locale: string; defaultLocale: string },
): Promise<StorefrontPage> {
  const [page] = await present([row], channel.locale, channel.defaultLocale, channel.id, true);
  if (!page) throw notFound();
  return page;
}

export function storefrontPageHandlers(
  attributes: PageAttributes,
  previewed: PreviewedPage,
  extras?: PageExtrasRenderer,
) {
  async function typeBySlug(environmentId: string, slug: string): Promise<PageTypeRow> {
    const [type] = await db
      .select()
      .from(schema.pageType)
      .where(and(eq(schema.pageType.environment_id, environmentId), eq(schema.pageType.slug, slug)))
      .limit(1);
    if (!type) throw notFound();
    return type;
  }

  const get: OperationHandler<typeof storefrontPageGet> = async (input, context) => {
    const environment = environmentOf(context);
    const channel = await resolveStorefrontChannel(context, input);
    const byType =
      input.page_type === undefined
        ? sql`true`
        : sql`p.page_type_id = ${(await typeBySlug(environment.id, input.page_type)).id}`;
    let row: PageRow | undefined;
    let page: StorefrontPage | undefined;
    if (input.preview_token !== undefined) {
      const draft = await previewed(environment.id, channel.id, input.preview_token);
      const found = await previewPage(draft, channel);
      // Any other page is read as without the token.
      if (input.id === undefined ? found.slug === input.slug : found.id === input.id) {
        row = draft;
        page = found;
      }
    }
    if (page) {
      // Found by its preview token.
    } else if (input.id !== undefined) {
      const id = decodePublicId('pag', input.id);
      if (id === undefined) throw notFound();
      const found = await db.execute<PageRow>(sql`select p.* from page p
        where p.environment_id = ${environment.id} and p.id = ${id} and ${byType}
          and ${VISIBLE(channel.id)}`);
      row = found.rows[0];
    } else {
      const slug = input.slug as string;
      const translated =
        channel.locale === channel.defaultLocale
          ? sql`false`
          : sql`exists (select 1 from page_translation t where t.page_id = p.id
              and t.locale = ${channel.locale} and t.slug = ${slug} and t.status = 'published')`;
      const found = await db.execute<PageRow>(sql`select p.* from page p
        where p.environment_id = ${environment.id} and ${byType} and ${VISIBLE(channel.id)}
          and (${translated} or p.slug = ${slug})
        order by (p.slug = ${slug}) asc limit 1`);
      row = found.rows[0];
    }
    if (!page) {
      if (!row) throw notFound();
      [page] = await present([dated(row)], channel.locale, channel.defaultLocale, channel.id);
      if (!page) throw notFound();
    }
    if (row) {
      [page = page] = await withAttributes(attributes, [row], [page], channel);
    }
    const html = input.content_format === 'html';
    const assets = input.expand_assets === true;
    if (!extras || (!html && !assets)) return page;
    return {
      ...page,
      ...(await extras(page, channel, environment.id, context, { html, assets })),
    };
  };

  const list: OperationHandler<typeof storefrontPageList> = async (input, context) => {
    const environment = environmentOf(context);
    const channel = await resolveStorefrontChannel(context, input);
    const type = await typeBySlug(environment.id, input.page_type);
    const filter = jsonInput(input.filter, 'filter', (raw) =>
      StorefrontPageFilterSchema.parse(raw),
    );
    await checkFilterable(type.id, filter?.attributes);
    const parent = filter?.parent === undefined ? undefined : decodePublicId('pag', filter.parent);
    if (filter?.parent !== undefined && parent === undefined) {
      throw new ApiError({ code: 'INVALID', field: 'filter.parent' });
    }
    const published = filter?.published_at;
    const matching = sql`${heldBy(filter?.attributes)}
      ${parent === undefined ? sql`` : sql`and p.parent_page_id = ${parent}`}
      ${published?.gte === undefined ? sql`` : sql`and p.published_at >= ${published.gte}`}
      ${published?.lte === undefined ? sql`` : sql`and p.published_at <= ${published.lte}`}`;
    const sort = input.sort ?? 'published_at';
    const cursorQuery = {
      op: 'storefront_page.list',
      filter: {
        channel: channel.id,
        page_type: input.page_type,
        locale: channel.locale,
        ...(filter === undefined ? {} : { filter }),
      },
      sort: [{ field: sort, direction: 'asc' as const, nulls: 'last' as const }],
    };
    const offset = input.after
      ? Number(context.cursors.verify(input.after, cursorQuery)[0] ?? 0)
      : 0;
    const order =
      sort === 'title'
        ? sql`lower(p.title), p.id`
        : sort === 'sort'
          ? sql`p.sort, p.id`
          : sql`p.published_at desc, p.id`;
    const rows = await db.execute<PageRow>(sql`select p.* from page p
      where p.environment_id = ${environment.id} and p.page_type_id = ${type.id}
        and ${VISIBLE(channel.id)} and ${matching}
      order by ${order} limit ${input.first + 1} offset ${offset}`);
    const pageRows = rows.rows.slice(0, input.first).map(dated);
    const pages = await present(pageRows, channel.locale, channel.defaultLocale, channel.id);
    const items = (await withAttributes(attributes, pageRows, pages, channel)).map(
      // eslint-disable-next-line @typescript-eslint/no-unused-vars -- summaries carry no content
      ({ content: _content, ...summary }) => summary,
    );
    const sign = (position: number) => context.cursors.sign(cursorQuery, [position]);
    return {
      items,
      page_info: {
        has_next_page: rows.rows.length > input.first,
        has_previous_page: offset > 0,
        start_cursor: items.length > 0 ? sign(offset) : null,
        end_cursor: items.length > 0 ? sign(offset + items.length) : null,
      },
    };
  };

  /** §9.6 `page_type.get`: the filterable attributes with the values visible pages hold. */
  const type: OperationHandler<typeof storefrontPageTypeGet> = async (input, context) => {
    const environment = environmentOf(context);
    const channel = await resolveStorefrontChannel(context, input);
    const row = await typeBySlug(environment.id, input.slug);
    return {
      slug: row.slug,
      name: row.name,
      url_prefix: prefixOf(row, channel.locale),
      attributes: await attributes.pageFacets(
        await filterableOf(row.id),
        sql`select p.id from page p where p.page_type_id = ${row.id} and ${VISIBLE(channel.id)}`,
        { locale: channel.locale, channelId: channel.id },
      ),
    };
  };

  return { get, list, type };
}
