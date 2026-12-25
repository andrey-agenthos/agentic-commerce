import { and, db, eq, inArray, isNull, or, schema, sql } from '@commerce/db';
import { emit, environmentOf } from '../attributes/support.js';
import type { OperationContext } from '../gateway/handlers.js';
import { pagePath, slugChain, type PageRow, type PageTypeRow } from './pages.js';
import type { ContentDependencies } from './ports.js';
import { reclaimPath, upsertRedirect, type RedirectDraft } from './redirect.handlers.js';
import { normalizePath, presentRedirect } from './redirects.js';
import { deletedBehaviorOf, loadSeoSettings } from './seo-settings.js';

// F21 §8.4.5 for pages (BR-F21-04, -05, -10, -43–45): F21 owns pages, so their redirects are
// written with the change itself, not by the `url_redirect_auto` consumer of the other modules.

/** A path of a page; `locale` null is the default one, others only where they differ from it. */
type Located = { path: string; locale: string | null };
export type PagePaths = Map<string, Located[]>;

const columns = (context: OperationContext) => ({
  version: sql`${schema.urlRedirect.version} + 1`,
  updated_by_type: context.principal.actor.type,
  updated_by_id: context.principal.actor.id,
});

async function pathsOf(row: PageRow, type: PageTypeRow): Promise<Located[]> {
  const own = pagePath(type, await slugChain(row));
  if (own === null) return [];
  const translated = await db
    .selectDistinct({ locale: schema.pageTranslation.locale })
    .from(schema.pageTranslation)
    .where(
      and(
        inArray(schema.pageTranslation.page_id, [...row.path_ids, row.id]),
        eq(schema.pageTranslation.status, 'published'),
      ),
    );
  const locales = new Set([
    ...translated.map((entry) => entry.locale),
    ...Object.keys(type.url_prefix_translations),
  ]);
  const out: Located[] = [{ path: own, locale: null }];
  for (const locale of locales) {
    const path = pagePath(type, await slugChain(row, locale), locale);
    if (path !== null && path !== own) out.push({ path, locale });
  }
  return out;
}

/** The paths of the pages that were ever public among `where` (BR-F21-44). */
async function publicPaths(environmentId: string, where: ReturnType<typeof and>) {
  const rows = await db
    .select({ page: schema.page, type: schema.pageType })
    .from(schema.page)
    .innerJoin(schema.pageType, eq(schema.pageType.id, schema.page.page_type_id))
    .where(
      and(
        eq(schema.page.environment_id, environmentId),
        isNull(schema.page.deleted_at),
        sql`${schema.page.first_published_at} is not null`,
        where,
      ),
    );
  const out: PagePaths = new Map();
  for (const { page, type } of rows) out.set(page.id, await pathsOf(page, type));
  return out;
}

/** A page and the pages under it. */
export const pathsUnder = (environmentId: string, pageId: string) =>
  publicPaths(
    environmentId,
    or(eq(schema.page.id, pageId), sql`${pageId}::uuid = any(${schema.page.path_ids})`),
  );
export const pathsOfType = (environmentId: string, typeId: string) =>
  publicPaths(environmentId, eq(schema.page.page_type_id, typeId));

/** §8.4.5: where the URL of a deleted entity goes; null for `none` (no rule). */
export function deletedTargetOf(
  behavior: ReturnType<typeof deletedBehaviorOf>['page'],
  parent: { type: 'category' | 'page'; id: string } | null,
) {
  if (behavior === 'none') return null;
  if (behavior === 'gone') {
    return {
      target_type: 'none' as const,
      target_entity_type: null,
      target_entity_id: null,
      status_code: 410,
    };
  }
  const to = behavior === 'redirect_parent' ? parent : null;
  return {
    target_type: 'entity' as const,
    target_entity_type: to?.type ?? ('home' as const),
    target_entity_id: to?.id ?? null,
    status_code: 301,
  };
}

/** Writes an automatic exact rule, unless the merchant has one for the path. */
export async function autoRule(
  context: OperationContext,
  deps: ContentDependencies,
  located: Located,
  draft: Omit<RedirectDraft, 'source_path' | 'match_type' | 'locale'>,
  livePath: string | null,
) {
  const [own] = await db
    .select({ id: schema.urlRedirect.id })
    .from(schema.urlRedirect)
    .where(
      and(
        eq(schema.urlRedirect.environment_id, environmentOf(context).id),
        eq(schema.urlRedirect.is_enabled, true),
        eq(schema.urlRedirect.match_type, 'exact'),
        eq(schema.urlRedirect.source_path_normalized, normalizePath(located.path)),
        isNull(schema.urlRedirect.channel_id),
        located.locale === null
          ? isNull(schema.urlRedirect.locale)
          : eq(schema.urlRedirect.locale, located.locale),
        inArray(schema.urlRedirect.origin, ['manual', 'import']),
      ),
    )
    .limit(1);
  if (own) return;
  await upsertRedirect(
    context,
    { ...draft, match_type: 'exact', source_path: located.path, locale: located.locale },
    () => Promise.resolve(livePath),
    deps,
  );
}

/** Live pages answer their paths again: redirects from there are disabled (BR-F21-43). */
export async function reclaimPages(context: OperationContext, pages: PagePaths) {
  for (const paths of pages.values()) {
    for (const { path, locale } of paths) await reclaimPath(context, path, locale);
  }
}

/** Pages that moved (slug, parent, translated slug): each old path leads to the page itself. */
export async function redirectMovedPages(
  context: OperationContext,
  deps: ContentDependencies,
  before: PagePaths,
  after: PagePaths,
  origin: 'auto_slug_change' | 'auto_path_change',
) {
  const settings = await loadSeoSettings(environmentOf(context).id);
  if (!settings.auto_redirect_on_slug_change) return;
  for (const [id, paths] of before) {
    const now = after.get(id) ?? [];
    const base = now.find((entry) => entry.locale === null)?.path;
    if (base === undefined) continue;
    for (const old of paths) {
      const path = now.find((entry) => entry.locale === old.locale)?.path ?? base;
      if (path === old.path) continue;
      await reclaimPath(context, path, old.locale);
      await autoRule(
        context,
        deps,
        old,
        {
          target_type: 'entity',
          target_entity_type: 'page',
          target_entity_id: id,
          status_code: 301,
          origin,
          origin_entity_type: 'page',
          origin_entity_id: id,
        },
        path,
      );
    }
  }
}

/**
 * Pages that lost their URLs (deleted, or their type is not routable any more): the old paths
 * follow `deleted_entity_behavior.page`. Redirects to a deleted page go the same way.
 */
export async function redirectLostPages(
  context: OperationContext,
  deps: ContentDependencies,
  pages: PagePaths,
  options: { parentId: string | null; deleted: boolean },
) {
  const environment = environmentOf(context);
  const behavior = deletedBehaviorOf(await loadSeoSettings(environment.id)).page;
  const parent =
    behavior === 'redirect_parent' && options.parentId !== null
      ? (await publicPaths(environment.id, eq(schema.page.id, options.parentId)))
          .get(options.parentId)
          ?.at(0)?.path
      : undefined;
  const target = deletedTargetOf(
    behavior,
    parent === undefined || options.parentId === null
      ? null
      : { type: 'page', id: options.parentId },
  );
  for (const [id, paths] of pages) {
    if (options.deleted) {
      const pointing = await db
        .update(schema.urlRedirect)
        .set({
          ...(target
            ? { ...target, target_path: null, target_url: null }
            : { is_enabled: false, disabled_reason: 'target_deleted' as const }),
          ...columns(context),
        })
        .where(
          and(
            eq(schema.urlRedirect.environment_id, environment.id),
            eq(schema.urlRedirect.is_enabled, true),
            eq(schema.urlRedirect.target_entity_type, 'page'),
            eq(schema.urlRedirect.target_entity_id, id),
          ),
        )
        .returning();
      for (const row of pointing) {
        await emit(context, 'url_redirect.updated', row.id, presentRedirect(row));
      }
    }
    if (target === null) continue;
    for (const located of paths) {
      await autoRule(
        context,
        deps,
        located,
        { ...target, origin: 'auto_delete', origin_entity_type: 'page', origin_entity_id: id },
        parent ?? '/',
      );
    }
  }
}

/**
 * BR-F21-04: another URL prefix moves every page of the type with one prefix rule per changed
 * prefix; a type without one before (`/about`) needs a rule per page.
 */
export async function redirectPrefixChange(
  context: OperationContext,
  deps: ContentDependencies,
  before: PageTypeRow,
  after: PageTypeRow,
  pages: PagePaths,
) {
  const environment = environmentOf(context);
  const settings = await loadSeoSettings(environment.id);
  if (!settings.auto_redirect_on_slug_change || pages.size === 0) return;
  const prefix = (type: PageTypeRow, locale: string | null) =>
    (locale === null ? undefined : type.url_prefix_translations[locale]) ?? type.url_prefix ?? '';
  const locales = [
    null,
    ...new Set([
      ...Object.keys(before.url_prefix_translations),
      ...Object.keys(after.url_prefix_translations),
    ]),
  ];
  const now = await pathsOfType(environment.id, after.id);
  await reclaimPages(context, now);
  for (const locale of locales) {
    const from = prefix(before, locale);
    const to = prefix(after, locale);
    if (from === to) continue;
    // The locale follows the default prefix: its rule covers it.
    if (
      locale !== null &&
      before.url_prefix_translations[locale] === undefined &&
      after.url_prefix_translations[locale] === undefined
    ) {
      continue;
    }
    if (from === '') {
      const only = new Map(
        [...pages].map(([id, paths]) => [id, paths.filter((entry) => entry.locale === locale)]),
      );
      await redirectMovedPages(context, deps, only, now, 'auto_path_change');
      continue;
    }
    // Rules of earlier changes: one from the new prefix would send its live pages away.
    const back = await db
      .update(schema.urlRedirect)
      .set({ is_enabled: false, disabled_reason: 'reclaimed', ...columns(context) })
      .where(
        and(
          eq(schema.urlRedirect.environment_id, environment.id),
          eq(schema.urlRedirect.is_enabled, true),
          eq(schema.urlRedirect.match_type, 'prefix'),
          inArray(schema.urlRedirect.origin, ['auto_path_change']),
          eq(schema.urlRedirect.source_path_normalized, normalizePath(`/${to}`)),
          locale === null
            ? isNull(schema.urlRedirect.locale)
            : eq(schema.urlRedirect.locale, locale),
        ),
      )
      .returning();
    for (const row of back) {
      await emit(context, 'url_redirect.updated', row.id, presentRedirect(row));
    }
    const [existing] = await db
      .select({ id: schema.urlRedirect.id })
      .from(schema.urlRedirect)
      .where(
        and(
          eq(schema.urlRedirect.environment_id, environment.id),
          eq(schema.urlRedirect.is_enabled, true),
          eq(schema.urlRedirect.match_type, 'prefix'),
          eq(schema.urlRedirect.source_path_normalized, normalizePath(`/${from}`)),
          isNull(schema.urlRedirect.channel_id),
          locale === null
            ? isNull(schema.urlRedirect.locale)
            : eq(schema.urlRedirect.locale, locale),
        ),
      );
    if (existing) continue;
    await upsertRedirect(
      context,
      {
        match_type: 'prefix',
        source_path: `/${from}/`,
        target_type: 'path',
        target_path: `/${to}`,
        locale,
        preserve_suffix: true,
        status_code: 301,
        origin: 'auto_path_change',
      },
      () => Promise.resolve(null),
      deps,
    );
  }
}
