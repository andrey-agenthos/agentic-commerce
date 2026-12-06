import {
  ApiError,
  assertExpectedVersion,
  encodePublicId,
  MAX_CATEGORIES_PER_ENVIRONMENT,
  MAX_CHILDREN_PER_CATEGORY,
  resolveList,
  type CategoryNode,
  type ListSpec,
  type categoryCreate,
  type categoryGet,
  type categoryList,
  type categoryTree,
  type categoryUpdate,
} from '@commerce/contracts';
import { and, db, eq, newId, schema, sql } from '@commerce/db';
import { predicateToSql, type FilterColumns } from '../attributes/sql-filter.js';
import {
  diffFields,
  emit,
  environmentOf,
  invalid,
  notFound,
  writeAudit,
} from '../attributes/support.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { buildPage, keysetWhere, orderBy, type SortColumns } from '../lists/index.js';
import { slugBase, freeSlug } from '../attributes/rules.js';
import type { CategoryDependencies } from './ports.js';
import { presentMany, presentOne, snapshotOf } from './present.js';
import { redirectsBetween, sendRedirects, snapshotPaths } from './redirects.js';
import {
  checkCanonicalUrl,
  checkFacetAttributes,
  checkFacetConfig,
  checkLayoutKey,
  checkName,
  checkSlug,
  checkStructuredData,
  imageAsset,
  optionalText,
  richDescription,
} from './rules.js';
import {
  appendedSort,
  assertDepth,
  categorySourceHash,
  childrenOf,
  findCategory,
  lockTree,
  pathFor,
  placeBetween,
  recomputeLocalizedPaths,
  recountChildren,
  slugPathFor,
  subtreeOf,
  type CategoryRow,
} from './tree.js';

// F08 §8.1, §9.2 categories (slice F08.1): the tree, one node at a time. Moving, reordering and
// deleting are in `tree.handlers.ts` (F08.2).

type CreateInput = Parameters<OperationHandler<typeof categoryCreate>>[0];
type UpdateInput = Parameters<OperationHandler<typeof categoryUpdate>>[0];
type Insert = typeof schema.category.$inferInsert;

/** Fields of a category whose change is reported in `category.updated` (§10.1). */
export const CHANGE_FIELDS = [
  'name',
  'slug',
  'slug_path',
  'sort_order',
  'description',
  'background_asset_id',
  'background_alt',
  'icon_asset_id',
  'is_visible',
  'default_sort',
  'facet_config',
  'layout_key',
  'seo_title',
  'seo_description',
  'seo_keywords',
  'og_image_asset_id',
  'canonical_url',
  'noindex',
  'structured_data_overrides',
  'external_reference',
  'metadata',
] as const;

const LIST_SPEC: ListSpec = {
  filters: {
    parent_id: ['eq', 'neq', 'in', 'nin', 'is_null'],
    depth: ['eq', 'neq', 'in', 'nin', 'lt', 'lte', 'gt', 'gte'],
    is_visible: ['eq'],
    name: ['eq', 'neq', 'in', 'nin', 'contains', 'starts_with'],
    slug: ['eq', 'neq', 'in', 'nin', 'contains', 'starts_with'],
    product_count_total: ['eq', 'neq', 'lt', 'lte', 'gt', 'gte'],
  },
  sortable: ['sort_order', 'name', 'created_at', 'updated_at', 'product_count_total'],
  defaultSort: [{ field: 'sort_order' }],
};

const SORT_COLUMNS: SortColumns = {
  id: sql`id`,
  sort_order: sql`sort_order`,
  name: sql`lower(name)`,
  created_at: sql`created_at`,
  updated_at: sql`updated_at`,
  product_count_total: sql`product_count_total`,
};
const FILTER_COLUMNS: FilterColumns = {
  id: { expr: sql`id`, type: 'uuid', prefix: 'cat' },
  created_at: { expr: sql`created_at`, type: 'timestamp' },
  updated_at: { expr: sql`updated_at`, type: 'timestamp' },
  parent_id: { expr: sql`parent_id`, type: 'uuid', prefix: 'cat' },
  depth: { expr: sql`depth`, type: 'number' },
  is_visible: { expr: sql`is_visible`, type: 'boolean' },
  name: { expr: sql`name`, type: 'text' },
  slug: { expr: sql`slug`, type: 'text' },
  product_count_total: { expr: sql`product_count_total`, type: 'number' },
};
const escapeLike = (text: string) => text.replaceAll(/[%_\\]/g, '\\$&');

/** The tree is read whole at most this big (§9.2 `category.tree`). */
const MAX_TREE_NODES = 10_000;

export const actorColumns = (context: OperationContext) => ({
  updated_by_type: context.principal.actor.type,
  updated_by_id: context.principal.actor.id,
});

export function categoryHandlers(deps: CategoryDependencies) {
  async function slugTaken(environmentId: string, slug: string, ignoreId?: string) {
    const rows = await db.execute(sql`select 1 from category
      where environment_id = ${environmentId} and slug = ${slug}
        ${ignoreId ? sql`and id <> ${ignoreId}` : sql``} limit 1`);
    return rows.rows.length > 0;
  }

  async function externalReferenceTaken(environmentId: string, value: string, ignoreId?: string) {
    const rows = await db.execute(sql`select 1 from category
      where environment_id = ${environmentId} and external_reference = ${value}
        ${ignoreId ? sql`and id <> ${ignoreId}` : sql``} limit 1`);
    return rows.rows.length > 0;
  }

  /** The columns of the fields both create and update accept; throws the first problem. */
  async function fieldColumns(
    input: CreateInput | UpdateInput,
    current: CategoryRow | undefined,
    environmentId: string,
  ): Promise<Partial<Insert>> {
    const out: Partial<Insert> = {};
    const description = await richDescription(input.description, 'description');
    if (description) {
      out.description = description.document;
      out.description_plaintext = description.plaintext;
    }
    if (input.background_asset_id !== undefined) {
      out.background_asset_id = await imageAsset(input.background_asset_id, 'background_asset_id');
    }
    if (input.icon_asset_id !== undefined) {
      out.icon_asset_id = await imageAsset(input.icon_asset_id, 'icon_asset_id');
    }
    if (input.og_image_asset_id !== undefined) {
      out.og_image_asset_id = await imageAsset(input.og_image_asset_id, 'og_image_asset_id');
    }
    if (input.background_alt !== undefined) out.background_alt = optionalText(input.background_alt);
    if (input.is_visible !== undefined) out.is_visible = input.is_visible;
    if (input.default_sort !== undefined) out.default_sort = input.default_sort;
    if (input.facet_config !== undefined) {
      checkFacetConfig(input.facet_config);
      await checkFacetAttributes(environmentId, input.facet_config);
      out.facet_config = input.facet_config;
    }
    if (input.layout_key !== undefined) {
      checkLayoutKey(input.layout_key);
      out.layout_key = input.layout_key;
    }
    if (input.seo_title !== undefined) out.seo_title = optionalText(input.seo_title);
    if (input.seo_description !== undefined) {
      out.seo_description = optionalText(input.seo_description);
    }
    if (input.seo_keywords !== undefined) {
      out.seo_keywords = input.seo_keywords === null ? null : input.seo_keywords;
    }
    if (input.canonical_url !== undefined) {
      checkCanonicalUrl(input.canonical_url);
      out.canonical_url = input.canonical_url;
    }
    if (input.noindex !== undefined) out.noindex = input.noindex;
    if (input.structured_data_overrides !== undefined) {
      checkStructuredData(input.structured_data_overrides);
      out.structured_data_overrides = input.structured_data_overrides;
    }
    if (input.external_reference !== undefined) {
      if (
        input.external_reference !== null &&
        input.external_reference !== current?.external_reference &&
        (await externalReferenceTaken(environmentId, input.external_reference, current?.id))
      ) {
        throw new ApiError({ code: 'UNIQUE', field: 'external_reference' });
      }
      out.external_reference = input.external_reference;
    }
    if (input.metadata !== undefined) out.metadata = input.metadata;
    if (input.private_metadata !== undefined) out.private_metadata = input.private_metadata;
    return out;
  }

  /** Upserts the translations of `input.translations` for `row`; returns the locales touched. */
  async function writeTranslations(
    environmentId: string,
    row: CategoryRow,
    translations: NonNullable<CreateInput['translations']>,
  ): Promise<string[]> {
    const touched: string[] = [];
    const seen = new Set<string>();
    for (const [index, translation] of translations.entries()) {
      const field = `translations[${String(index)}]`;
      if (seen.has(translation.locale)) throw invalid(`${field}.locale`, 'duplicate');
      seen.add(translation.locale);
      if (!(await deps.locales.isTranslatable(translation.locale))) {
        throw invalid(`${field}.locale`, 'locale_not_enabled');
      }
      const description = await richDescription(translation.description, `${field}.description`);
      const values: Partial<typeof schema.categoryTranslation.$inferInsert> = {};
      if (translation.name !== undefined) {
        values.name =
          translation.name === null ? null : checkName(translation.name, `${field}.name`);
      }
      if (translation.slug !== undefined) {
        values.slug =
          translation.slug === null ? null : checkSlug(translation.slug, `${field}.slug`);
      }
      if (description) {
        values.description = description.document;
        values.description_plaintext = description.plaintext;
      }
      if (translation.seo_title !== undefined)
        values.seo_title = optionalText(translation.seo_title);
      if (translation.seo_description !== undefined) {
        values.seo_description = optionalText(translation.seo_description);
      }
      if (translation.background_alt !== undefined) {
        values.background_alt = optionalText(translation.background_alt);
      }
      const written = {
        ...values,
        status: translation.status ?? 'published',
        translated_by: translation.translated_by ?? 'human',
        source_hash: categorySourceHash(row),
        updated_at: new Date(),
      };
      try {
        await db
          .insert(schema.categoryTranslation)
          .values({
            environment_id: environmentId,
            category_id: row.id,
            locale: translation.locale,
            ...written,
          })
          .onConflictDoUpdate({
            target: [schema.categoryTranslation.category_id, schema.categoryTranslation.locale],
            set: written,
          });
      } catch (error) {
        throw uniqueViolation(error, `${field}.slug`);
      }
      touched.push(translation.locale);
    }
    return touched;
  }

  /** A unique index violation as the `UNIQUE` error of the field. */
  function uniqueViolation(error: unknown, field: string): unknown {
    let current: unknown = error;
    for (let depth = 0; depth < 4 && current !== null && typeof current === 'object'; depth += 1) {
      if ((current as { code?: unknown }).code === '23505') {
        return new ApiError({ code: 'UNIQUE', field });
      }
      current = (current as { cause?: unknown }).cause;
    }
    return error;
  }

  async function applyRenumber(environmentId: string, renumber: Map<string, number>) {
    for (const [id, sort] of renumber) {
      await db
        .update(schema.category)
        .set({ sort_order: sort })
        .where(and(eq(schema.category.environment_id, environmentId), eq(schema.category.id, id)));
    }
  }

  // -------------------------------------------------------------------------------------------
  // create (§8.1)

  async function createOne(input: CreateInput, context: OperationContext): Promise<CategoryRow> {
    const environment = environmentOf(context);
    await lockTree(environment.id);
    const name = checkName(input.name);
    const parent =
      input.parent_id === undefined || input.parent_id === null
        ? null
        : await findCategory(environment.id, input.parent_id, { lock: true, field: 'parent_id' });
    const depth = parent ? parent.depth + 1 : 0;
    assertDepth(depth + 1);
    if (parent && parent.children_count >= MAX_CHILDREN_PER_CATEGORY) {
      throw new ApiError({
        code: 'PLAN_LIMIT_EXCEEDED',
        field: 'parent_id',
        details: { limit: MAX_CHILDREN_PER_CATEGORY, reason: 'children_per_category' },
      });
    }
    const total = await db.execute<{ n: string }>(
      sql`select count(*)::text as n from category where environment_id = ${environment.id}`,
    );
    if (Number(total.rows[0]?.n ?? 0) >= MAX_CATEGORIES_PER_ENVIRONMENT) {
      throw new ApiError({
        code: 'PLAN_LIMIT_EXCEEDED',
        details: { limit: MAX_CATEGORIES_PER_ENVIRONMENT, reason: 'categories_per_environment' },
      });
    }
    let slug: string;
    if (input.slug !== undefined) {
      checkSlug(input.slug);
      if (await slugTaken(environment.id, input.slug)) {
        throw new ApiError({ code: 'UNIQUE', field: 'slug' });
      }
      slug = input.slug;
    } else {
      slug = await freeSlug(slugBase(name, 'category'), (candidate) =>
        slugTaken(environment.id, candidate),
      );
    }
    const fields = await fieldColumns(input, undefined, environment.id);
    const siblings = await childrenOf(environment.id, parent?.id ?? null, { lock: true });
    let sort = appendedSort(siblings);
    if (input.position !== undefined && input.position < siblings.length) {
      const placed = placeBetween(siblings, input.position);
      sort = placed.sort;
      if (placed.renumber) await applyRenumber(environment.id, placed.renumber);
    }
    const id = newId();
    const [row] = await db
      .insert(schema.category)
      .values({
        ...fields,
        id,
        environment_id: environment.id,
        parent_id: parent?.id ?? null,
        path: pathFor(parent?.path ?? null, id),
        depth,
        sort_order: sort,
        name,
        slug,
        slug_path: slugPathFor(parent?.slug_path ?? null, slug),
        created_by_type: context.principal.actor.type,
        created_by_id: context.principal.actor.id,
        ...actorColumns(context),
      })
      .returning();
    if (!row) throw new ApiError({ code: 'INTERNAL' });
    await recountChildren(environment.id, [parent?.id ?? null]);
    if (input.translations && input.translations.length > 0) {
      await writeTranslations(environment.id, row, input.translations);
      try {
        await recomputeLocalizedPaths(environment.id, row.path);
      } catch (error) {
        throw uniqueViolation(error, 'translations');
      }
    }
    // The row again: the parent's children_count is not on it, the node's own columns are.
    const created = await findCategory(environment.id, encodePublicId('cat', row.id));
    await writeAudit(deps.audit, context, {
      operation: 'category.create',
      action: 'create',
      resource: { type: 'category', id: created.id, display: created.name },
      after: created,
    });
    await emit(context, 'category.created', created.id, await snapshotOf(created));
    return created;
  }

  // -------------------------------------------------------------------------------------------
  // update

  async function updateOne(input: UpdateInput, context: OperationContext): Promise<CategoryRow> {
    const environment = environmentOf(context);
    await lockTree(environment.id);
    const current = await findCategory(environment.id, input.id, { lock: true, field: 'id' });
    assertExpectedVersion(current.version, input.expected_version);
    const changes: Partial<Insert> = await fieldColumns(input, current, environment.id);
    if (input.name !== undefined) changes.name = checkName(input.name);
    let slugChanged = false;
    if (input.slug !== undefined && input.slug !== current.slug) {
      checkSlug(input.slug);
      if (await slugTaken(environment.id, input.slug, current.id)) {
        throw new ApiError({ code: 'UNIQUE', field: 'slug' });
      }
      changes.slug = input.slug;
      slugChanged = true;
    }
    const translationsGiven = input.translations !== undefined && input.translations.length > 0;
    const wantsRedirects = input.create_redirects !== false;
    const subtreeBefore =
      (slugChanged || translationsGiven) && wantsRedirects
        ? await subtreeOf(environment.id, current.path)
        : [];
    const before = await snapshotPaths(environment.id, subtreeBefore);

    if (slugChanged) {
      const parent = current.parent_id
        ? await findCategory(environment.id, encodePublicId('cat', current.parent_id))
        : null;
      const newSlugPath = slugPathFor(parent?.slug_path ?? null, changes.slug as string);
      changes.slug_path = newSlugPath;
      await db.execute(
        sql`update category set slug_path = ${newSlugPath} || substr(slug_path, ${current.slug_path.length + 1}),
              version = version + 1, updated_at = now(),
              updated_by_type = ${context.principal.actor.type}, updated_by_id = ${context.principal.actor.id}
            where environment_id = ${environment.id} and path like ${`${current.path.replaceAll(/[%_\\]/g, '\\$&')}%`}
              and id <> ${current.id}`,
      );
    }
    const [updated] = await db
      .update(schema.category)
      .set({
        ...changes,
        version: sql`${schema.category.version} + 1`,
        ...actorColumns(context),
      })
      .where(eq(schema.category.id, current.id))
      .returning();
    if (!updated) throw notFound();
    let translationChanges: string[] = [];
    if (translationsGiven) {
      translationChanges = await writeTranslations(
        environment.id,
        updated,
        input.translations ?? [],
      );
    }
    if (slugChanged || translationsGiven) {
      try {
        await recomputeLocalizedPaths(environment.id, updated.path);
      } catch (error) {
        throw uniqueViolation(error, 'translations');
      }
    }
    if (subtreeBefore.length > 0) {
      const subtreeAfter = await subtreeOf(environment.id, updated.path);
      const after = await snapshotPaths(environment.id, subtreeAfter);
      await sendRedirects(
        deps.redirects,
        redirectsBetween(before, after, 'category_slug_changed'),
        context,
      );
    }
    await writeAudit(deps.audit, context, {
      operation: 'category.update',
      action: 'update',
      resource: { type: 'category', id: updated.id, display: updated.name },
      before: current,
      after: updated,
    });
    const diff = diffFields(current, updated, CHANGE_FIELDS);
    if (translationChanges.length > 0) diff['translations'] = [null, translationChanges];
    if (Object.keys(diff).length > 0) {
      await emit(context, 'category.updated', updated.id, await snapshotOf(updated), diff);
    }
    return updated;
  }

  // -------------------------------------------------------------------------------------------
  // handlers

  return {
    list: (async (input, context) => {
      const environment = environmentOf(context);
      const list = resolveList(input, LIST_SPEC);
      const cursorQuery = {
        op: 'category.list',
        filter: input.filter ?? null,
        search: list.search,
        sort: list.sort,
      };
      const after = list.after ? context.cursors.verify(list.after, cursorQuery) : undefined;
      const search = list.search
        ? sql`(name ilike ${`%${escapeLike(list.search)}%`} or slug ilike ${`%${escapeLike(list.search)}%`})`
        : sql`true`;
      const found = await db.execute<CategoryRow & { name_key: string }>(sql`
        select *, lower(name) as name_key from category
        where environment_id = ${environment.id}
          and ${predicateToSql(list.filter, FILTER_COLUMNS)} and ${search}
          and ${after ? keysetWhere(list.sort, after, SORT_COLUMNS) : sql`true`}
        order by ${orderBy(list.sort, SORT_COLUMNS)}
        limit ${list.first + 1}`);
      const cursorSort = list.sort.map((key) =>
        key.field === 'name' ? { ...key, field: 'name_key' } : key,
      );
      const page = buildPage(
        found.rows,
        { ...list, sort: cursorSort },
        cursorQuery,
        context.cursors,
      );
      let total: number | undefined;
      if (list.includeTotal) {
        const counted = await db.execute<{ n: string }>(
          sql`select count(*)::text as n from category
            where environment_id = ${environment.id}
              and ${predicateToSql(list.filter, FILTER_COLUMNS)} and ${search}`,
        );
        total = Number(counted.rows[0]?.n ?? 0);
      }
      return {
        items: await presentMany(page.items.map(withDates)),
        page_info: page.page_info,
        ...(total === undefined ? {} : { total_count: total }),
      };
    }) satisfies OperationHandler<typeof categoryList>,

    get: (async (input, context) => {
      const environment = environmentOf(context);
      return presentOne(await findCategory(environment.id, input.id, { field: 'id' }));
    }) satisfies OperationHandler<typeof categoryGet>,

    tree: (async (input, context) => {
      const environment = environmentOf(context);
      const root = input.root_id
        ? await findCategory(environment.id, input.root_id, { field: 'root_id' })
        : null;
      const levels = input.max_depth ?? 10;
      const baseDepth = root?.depth ?? 0;
      const rows = await db
        .select()
        .from(schema.category)
        .where(
          sql`${schema.category.environment_id} = ${environment.id}
            and ${root ? sql`${schema.category.path} like ${`${root.path.replaceAll(/[%_\\]/g, '\\$&')}%`}` : sql`true`}
            and ${schema.category.depth} < ${baseDepth + levels}`,
        )
        .orderBy(schema.category.depth, schema.category.sort_order, schema.category.id)
        .limit(MAX_TREE_NODES + 1);
      if (rows.length > MAX_TREE_NODES) throw invalid('root_id', 'tree_too_large');
      const nodes = new Map<string, CategoryNode>();
      const items: CategoryNode[] = [];
      for (const row of rows) {
        const node: CategoryNode = {
          id: encodePublicId('cat', row.id),
          name: row.name,
          slug: row.slug,
          slug_path: row.slug_path,
          depth: row.depth,
          is_visible: row.is_visible,
          children_count: row.children_count,
          ...(input.include_counts ? { product_count_total: row.product_count_total } : {}),
          children: [],
        };
        nodes.set(row.id, node);
        const parent = row.parent_id === null ? undefined : nodes.get(row.parent_id);
        if (parent && row.id !== root?.id) parent.children.push(node);
        else if (row.id === root?.id || row.parent_id === null) items.push(node);
      }
      return { items, total: rows.length };
    }) satisfies OperationHandler<typeof categoryTree>,

    create: (async (input, context) =>
      presentOne(await createOne(input, context))) satisfies OperationHandler<
      typeof categoryCreate
    >,

    update: (async (input, context) =>
      presentOne(await updateOne(input, context))) satisfies OperationHandler<
      typeof categoryUpdate
    >,

    slugTaken,
  };
}

/** `db.execute` rows carry timestamps as text; the presenter wants dates. */
function withDates(row: CategoryRow): CategoryRow {
  const date = (value: Date | string | null): Date | null =>
    value === null ? null : new Date(value);
  return {
    ...row,
    created_at: date(row.created_at) as Date,
    updated_at: date(row.updated_at) as Date,
    counts_refreshed_at: date(row.counts_refreshed_at),
  };
}

export type CategoryHandlers = ReturnType<typeof categoryHandlers>;
