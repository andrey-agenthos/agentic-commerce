import { createHash } from 'node:crypto';
import { ApiError, decodePublicId, MAX_CATEGORY_DEPTH } from '@commerce/contracts';
import { and, db, eq, schema, sql } from '@commerce/db';
import { notFound } from '../attributes/support.js';

// F08 §8: the category tree. All structure changes of one environment run under one advisory
// lock (BR-F08-13); paths and slug paths are maintained here and nowhere else.

export type CategoryRow = schema.CategoryRow;

/** How long a tree mutation waits for the environment lock before it answers CONFLICT. */
const LOCK_WAIT = '5s';

/**
 * `catalog_tree:{environment_id}` (BR-F08-13): held until the transaction ends. A wait of more than
 * five seconds is `CONFLICT`, which a client may retry.
 */
export async function lockTree(environmentId: string): Promise<void> {
  try {
    await db.execute(sql`select set_config('lock_timeout', ${LOCK_WAIT}, true)`);
    await db.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`catalog_tree:${environmentId}`}, 0))`,
    );
  } catch (error) {
    if (isLockTimeout(error)) {
      throw new ApiError({ code: 'CONFLICT', details: { reason: 'catalog_tree_busy' } });
    }
    throw error;
  }
}

function isLockTimeout(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current !== null && typeof current === 'object'; depth += 1) {
    if ((current as { code?: unknown }).code === '55P03') return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

export const idsOfPath = (path: string): string[] => path.split('/').filter((part) => part !== '');

/** `parent.path || id || '/'` (BR-F08-02). */
export const pathFor = (parentPath: string | null, id: string): string =>
  `${parentPath ?? '/'}${id}/`;

export const slugPathFor = (parentSlugPath: string | null, slug: string): string =>
  parentSlugPath === null ? slug : `${parentSlugPath}/${slug}`;

/** The step between sibling `sort_order` values (BR-F08-05). */
export const SORT_STEP = 1024;

/** `cat_…`, `slug:<slug>` or `ext:<external_reference>`. */
export async function findCategory(
  environmentId: string,
  ref: string,
  options: { lock?: boolean; field?: string } = {},
): Promise<CategoryRow> {
  let where: ReturnType<typeof sql> | undefined;
  if (ref.startsWith('slug:')) where = sql`${schema.category.slug} = ${ref.slice(5)}`;
  else if (ref.startsWith('ext:')) {
    where = sql`${schema.category.external_reference} = ${ref.slice(4)}`;
  } else {
    const id = decodePublicId('cat', ref);
    if (id) where = sql`${schema.category.id} = ${id}`;
  }
  if (!where) throw notFound(options.field);
  const query = db
    .select()
    .from(schema.category)
    .where(and(eq(schema.category.environment_id, environmentId), where))
    .limit(1);
  const row = (await (options.lock ? query.for('update') : query))[0];
  if (!row) throw notFound(options.field);
  return row;
}

const escapeLike = (text: string) => text.replaceAll(/[%_\\]/g, '\\$&');

/** The node and every descendant, shallowest first. */
export async function subtreeOf(environmentId: string, path: string): Promise<CategoryRow[]> {
  return db
    .select()
    .from(schema.category)
    .where(
      sql`${schema.category.environment_id} = ${environmentId}
        and ${schema.category.path} like ${`${escapeLike(path)}%`}`,
    )
    .orderBy(schema.category.depth, schema.category.sort_order, schema.category.id);
}

/** The siblings under a parent (null = roots) in order. */
export async function childrenOf(
  environmentId: string,
  parentId: string | null,
  options: { lock?: boolean } = {},
): Promise<CategoryRow[]> {
  const query = db
    .select()
    .from(schema.category)
    .where(
      and(
        eq(schema.category.environment_id, environmentId),
        parentId === null
          ? sql`${schema.category.parent_id} is null`
          : eq(schema.category.parent_id, parentId),
      ),
    )
    .orderBy(schema.category.sort_order, schema.category.id);
  return options.lock ? query.for('update') : query;
}

export async function loadByIds(
  environmentId: string,
  ids: readonly string[],
): Promise<Map<string, CategoryRow>> {
  if (ids.length === 0) return new Map();
  const rows = await db
    .select()
    .from(schema.category)
    .where(
      and(
        eq(schema.category.environment_id, environmentId),
        sql`${schema.category.id} in (${sql.join(
          ids.map((id) => sql`${id}`),
          sql`, `,
        )})`,
      ),
    );
  return new Map(rows.map((row) => [row.id, row]));
}

/** Height of a subtree above its root: 0 for a leaf (§8.3). */
export const heightOf = (nodes: readonly CategoryRow[], root: CategoryRow): number =>
  nodes.reduce((max, node) => Math.max(max, node.depth - root.depth), 0);

export function assertDepth(requiredLevels: number): void {
  if (requiredLevels > MAX_CATEGORY_DEPTH) {
    throw new ApiError(
      {
        code: 'CATEGORY_MAX_DEPTH',
        message: 'A category tree can have at most 10 levels.',
        messageKey: 'errors.CATEGORY_MAX_DEPTH',
        details: { max_depth: MAX_CATEGORY_DEPTH, required_depth: requiredLevels },
      },
      { status: 422 },
    );
  }
}

/**
 * Where a node sorts among siblings placed at `index` (0-based), given the siblings without it
 * (§8.2). Renumbers all siblings by `SORT_STEP` when the gap is gone; returns the renumbered rows.
 */
export function placeBetween(
  siblings: readonly { id: string; sort_order: number }[],
  index: number,
): { sort: number; renumber?: Map<string, number> } {
  const at = Math.min(Math.max(index, 0), siblings.length);
  const prev = siblings[at - 1]?.sort_order;
  const next = siblings[at]?.sort_order;
  if (prev === undefined) return { sort: (next ?? SORT_STEP) - SORT_STEP };
  if (next === undefined) return { sort: prev + SORT_STEP };
  if (next - prev >= 2) return { sort: Math.floor((prev + next) / 2) };
  const renumber = new Map<string, number>();
  let step = 0;
  for (const [position, sibling] of siblings.entries()) {
    if (position === at) step += 1;
    step += 1;
    renumber.set(sibling.id, step * SORT_STEP);
  }
  return { sort: (at + 1) * SORT_STEP - Math.floor(SORT_STEP / 2), renumber };
}

/** Sort of a node appended after the last sibling. */
export const appendedSort = (siblings: readonly { sort_order: number }[]): number =>
  (siblings.at(-1)?.sort_order ?? 0) + SORT_STEP;

// ---------------------------------------------------------------------------------------------
// Localized slug paths (§5.2 note, §8.3)

/** The hash a translation keeps of the default-locale values it was written from. */
export function categorySourceHash(row: {
  name: string;
  description_plaintext: string | null;
  seo_title: string | null;
  seo_description: string | null;
  background_alt: string | null;
  slug: string;
}): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        row.name,
        row.slug,
        row.description_plaintext,
        row.seo_title,
        row.seo_description,
        row.background_alt,
      ]),
    )
    .digest('hex');
}

/**
 * Recomputes the localized slug paths of the subtree under `rootPath` (the node itself included).
 * Each segment is the ancestor's published localized slug, else its default slug. A node gets a
 * path in a locale when any segment of its chain has a localized slug; when none does, the path
 * is cleared.
 */
export async function recomputeLocalizedPaths(
  environmentId: string,
  rootPath: string,
): Promise<void> {
  const subtree = await subtreeOf(environmentId, rootPath);
  if (subtree.length === 0) return;
  const chainIds = new Set<string>();
  for (const node of subtree) for (const id of idsOfPath(node.path)) chainIds.add(id);
  const chain = await loadByIds(environmentId, [...chainIds]);
  const translations = await db
    .select({
      category_id: schema.categoryTranslation.category_id,
      locale: schema.categoryTranslation.locale,
      slug: schema.categoryTranslation.slug,
      slug_path: schema.categoryTranslation.slug_path,
    })
    .from(schema.categoryTranslation)
    .where(
      and(
        eq(schema.categoryTranslation.environment_id, environmentId),
        sql`${schema.categoryTranslation.category_id} in (${sql.join(
          [...chainIds].map((id) => sql`${id}`),
          sql`, `,
        )}) and ${schema.categoryTranslation.status} = 'published'`,
      ),
    );
  // locale → category id → slug
  const slugs = new Map<string, Map<string, string>>();
  for (const row of translations) {
    if (row.slug === null) continue;
    let byCategory = slugs.get(row.locale);
    if (!byCategory) {
      byCategory = new Map<string, string>();
      slugs.set(row.locale, byCategory);
    }
    byCategory.set(row.category_id, row.slug);
  }
  const existing = new Map(
    translations.map((row) => [`${row.category_id}|${row.locale}`, row.slug_path]),
  );
  // Rows of the subtree that already exist in locales without any localized slug left.
  const locales = new Set<string>([...slugs.keys()]);
  for (const row of translations) locales.add(row.locale);
  for (const node of subtree) {
    for (const locale of locales) {
      const byCategory = slugs.get(locale);
      const ids = idsOfPath(node.path);
      const localized = byCategory !== undefined && ids.some((id) => byCategory.has(id));
      const key = `${node.id}|${locale}`;
      if (!localized) {
        if (existing.get(key) !== null && existing.get(key) !== undefined) {
          await db
            .update(schema.categoryTranslation)
            .set({ slug_path: null })
            .where(
              and(
                eq(schema.categoryTranslation.category_id, node.id),
                eq(schema.categoryTranslation.locale, locale),
              ),
            );
        }
        continue;
      }
      const path = ids.map((id) => byCategory.get(id) ?? chain.get(id)?.slug ?? '').join('/');
      if (existing.get(key) === path) continue;
      await db
        .insert(schema.categoryTranslation)
        .values({
          environment_id: environmentId,
          category_id: node.id,
          locale,
          slug_path: path,
          source_hash: categorySourceHash(node),
        })
        .onConflictDoUpdate({
          target: [schema.categoryTranslation.category_id, schema.categoryTranslation.locale],
          set: { slug_path: path },
        });
    }
  }
}

/** Recounts `children_count` of the given parents from the rows. */
export async function recountChildren(
  environmentId: string,
  parentIds: readonly (string | null)[],
): Promise<void> {
  const ids = [...new Set(parentIds.filter((id): id is string => id !== null))];
  for (const id of ids) {
    await db.execute(
      sql`update category set children_count =
            (select count(*) from category c where c.environment_id = ${environmentId} and c.parent_id = ${id})
          where environment_id = ${environmentId} and id = ${id}`,
    );
  }
}
