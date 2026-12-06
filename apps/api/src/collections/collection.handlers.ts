import {
  ApiError,
  assertExpectedVersion,
  categoryError,
  decodePublicId,
  MAX_COLLECTION_PINS,
  MAX_COLLECTIONS_PER_ENVIRONMENT,
  MAX_SMART_COLLECTIONS_PER_ENVIRONMENT,
  resolveList,
  type ListSpec,
  type collectionBulkDelete,
  type collectionBulkPublish,
  type collectionConvertKind,
  type collectionCreate,
  type collectionDelete,
  type collectionDuplicate,
  type collectionGet,
  type collectionList,
  type collectionUpdate,
  type collectionUpdateChannelListings,
} from '@commerce/contracts';
import { and, db, eq, newId, schema, sql } from '@commerce/db';
import { freeSlug, slugBase } from '../attributes/rules.js';
import { predicateToSql, type FilterColumns } from '../attributes/sql-filter.js';
import {
  diffFields,
  emit,
  environmentOf,
  invalid,
  notFound,
  writeAudit,
} from '../attributes/support.js';
import {
  checkCanonicalUrl,
  checkName,
  checkSlug,
  checkStructuredData,
  imageAsset,
  optionalText,
  richDescription,
} from '../categories/rules.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { buildPage, keysetWhere, orderBy, type SortColumns } from '../lists/index.js';
import { channelGuard, resolveChannel } from '../products/list-sql.js';
import { uniqueViolation } from '../brands/brand.handlers.js';
import { freezeToManual } from './convert.js';
import type { CollectionDependencies } from './ports.js';
import { normalizeRules } from './rules.js';
import { rewriteRuleValues } from './rule-rewrite.js';
import {
  chn,
  col,
  collectionSourceHash,
  emitProductsChanged,
  findCollection,
  loadRules,
  manualOrder,
  presentCollection,
  presentCollections,
  recountCollection,
  replaceRules,
  snapshotOf,
  writePins,
  applyManualOrder,
  type CollectionRow,
} from './store.js';

// F08 §9.3 collections (slices F08.8 and F08.9): CRUD, conversion, duplication, channel listings.

type CreateInput = Parameters<OperationHandler<typeof collectionCreate>>[0];
type UpdateInput = Parameters<OperationHandler<typeof collectionUpdate>>[0];
type Insert = typeof schema.collection.$inferInsert;

export const COLLECTION_CHANGE_FIELDS = [
  'name',
  'slug',
  'description',
  'sort_strategy',
  'best_selling_window_days',
  'rule_match',
  'evaluation_scope',
  'background_asset_id',
  'background_alt',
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
    kind: ['eq', 'in'],
    materialization_status: ['eq', 'in'],
    name: ['eq', 'neq', 'in', 'nin', 'contains', 'starts_with'],
    slug: ['eq', 'neq', 'in', 'nin', 'contains', 'starts_with'],
    product_count: ['eq', 'neq', 'lt', 'lte', 'gt', 'gte'],
  },
  sortable: ['name', 'created_at', 'updated_at', 'product_count'],
  defaultSort: [{ field: 'name' }],
};
const SORT_COLUMNS: SortColumns = {
  id: sql`id`,
  name: sql`lower(name)`,
  created_at: sql`created_at`,
  updated_at: sql`updated_at`,
  product_count: sql`product_count`,
};
const FILTER_COLUMNS: FilterColumns = {
  id: { expr: sql`id`, type: 'uuid', prefix: 'col' },
  created_at: { expr: sql`created_at`, type: 'timestamp' },
  updated_at: { expr: sql`updated_at`, type: 'timestamp' },
  kind: { expr: sql`kind`, type: 'text' },
  materialization_status: { expr: sql`materialization_status`, type: 'text' },
  name: { expr: sql`name`, type: 'text' },
  slug: { expr: sql`slug`, type: 'text' },
  product_count: { expr: sql`product_count`, type: 'number' },
};
const escapeLike = (text: string) => text.replaceAll(/[%_\\]/g, '\\$&');

const actorColumns = (context: OperationContext) => ({
  updated_by_type: context.principal.actor.type,
  updated_by_id: context.principal.actor.id,
});

export function collectionHandlers(deps: CollectionDependencies) {
  async function taken(
    column: 'slug' | 'external_reference',
    environmentId: string,
    value: string,
    ignoreId?: string,
  ) {
    const rows = await db.execute(sql`select 1 from collection
      where environment_id = ${environmentId} and ${sql.raw(column)} = ${value}
        ${ignoreId ? sql`and id <> ${ignoreId}` : sql``} limit 1`);
    return rows.rows.length > 0;
  }

  async function fieldColumns(
    input: CreateInput | UpdateInput,
    current: CollectionRow | undefined,
    environmentId: string,
  ): Promise<Partial<Insert>> {
    const out: Partial<Insert> = {};
    const description = await richDescription(input.description, 'description');
    if (description) {
      out.description = description.document;
      out.description_plaintext = description.plaintext;
    }
    if (input.background_asset_id !== undefined)
      out.background_asset_id = await imageAsset(input.background_asset_id, 'background_asset_id');
    if (input.og_image_asset_id !== undefined)
      out.og_image_asset_id = await imageAsset(input.og_image_asset_id, 'og_image_asset_id');
    if (input.background_alt !== undefined) out.background_alt = optionalText(input.background_alt);
    if (input.seo_title !== undefined) out.seo_title = optionalText(input.seo_title);
    if (input.seo_description !== undefined)
      out.seo_description = optionalText(input.seo_description);
    if (input.seo_keywords !== undefined) out.seo_keywords = input.seo_keywords ?? [];
    if (input.canonical_url !== undefined) {
      checkCanonicalUrl(input.canonical_url);
      out.canonical_url = input.canonical_url;
    }
    if (input.noindex !== undefined) out.noindex = input.noindex;
    if (input.structured_data_overrides !== undefined) {
      checkStructuredData(input.structured_data_overrides);
      out.structured_data_overrides = input.structured_data_overrides;
    }
    if (input.sort_strategy !== undefined) out.sort_strategy = input.sort_strategy;
    if (input.best_selling_window_days !== undefined)
      out.best_selling_window_days = input.best_selling_window_days;
    if (input.external_reference !== undefined) {
      if (
        input.external_reference !== null &&
        input.external_reference !== current?.external_reference &&
        (await taken('external_reference', environmentId, input.external_reference, current?.id))
      ) {
        throw new ApiError({ code: 'UNIQUE', field: 'external_reference' });
      }
      out.external_reference = input.external_reference;
    }
    if (input.metadata !== undefined) out.metadata = input.metadata;
    if (input.private_metadata !== undefined) out.private_metadata = input.private_metadata;
    return out;
  }

  async function writeTranslations(
    environmentId: string,
    row: CollectionRow,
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
      const values: Partial<typeof schema.collectionTranslation.$inferInsert> = {};
      if (translation.name !== undefined)
        values.name =
          translation.name === null ? null : checkName(translation.name, `${field}.name`);
      if (translation.slug !== undefined)
        values.slug =
          translation.slug === null ? null : checkSlug(translation.slug, `${field}.slug`);
      if (description) {
        values.description = description.document;
        values.description_plaintext = description.plaintext;
      }
      if (translation.seo_title !== undefined)
        values.seo_title = optionalText(translation.seo_title);
      if (translation.seo_description !== undefined)
        values.seo_description = optionalText(translation.seo_description);
      if (translation.background_alt !== undefined)
        values.background_alt = optionalText(translation.background_alt);
      const written = {
        ...values,
        status: translation.status ?? 'published',
        translated_by: translation.translated_by ?? 'human',
        source_hash: collectionSourceHash(row),
        updated_at: new Date(),
      };
      try {
        await db
          .insert(schema.collectionTranslation)
          .values({
            environment_id: environmentId,
            collection_id: row.id,
            locale: translation.locale,
            ...written,
          })
          .onConflictDoUpdate({
            target: [
              schema.collectionTranslation.collection_id,
              schema.collectionTranslation.locale,
            ],
            set: written,
          });
      } catch (error) {
        throw uniqueViolation(error, `${field}.slug`);
      }
      touched.push(translation.locale);
    }
    return touched;
  }

  /** Raw product uuids of references; unknown ones are NOT_FOUND on their index. */
  function productIdsOf(refs: readonly string[], field: string): string[] {
    const out: string[] = [];
    for (const [index, ref] of refs.entries()) {
      const id = decodePublicId('prd', ref);
      if (id === undefined) throw notFound(`${field}[${String(index)}]`);
      if (!out.includes(id)) out.push(id);
    }
    return out;
  }

  /** `collection.published` / `.unpublished` follow the visibility of a listing (§7.1). */
  async function reportVisibility(
    context: OperationContext,
    row: CollectionRow,
    listing: { channel_id: string; published_at: Date | null; unpublish_at: Date | null },
    visible: boolean,
    reason: 'manual' | 'listing_removed',
  ) {
    await emit(context, visible ? 'collection.published' : 'collection.unpublished', row.id, {
      collection: { id: col(row.id), name: row.name, slug: row.slug },
      channel_id: chn(listing.channel_id),
      published_at: listing.published_at ? new Date(listing.published_at).toISOString() : null,
      unpublish_at: listing.unpublish_at ? new Date(listing.unpublish_at).toISOString() : null,
      reason,
    });
  }

  const isVisibleNow = (listing: {
    is_published: boolean;
    published_at: Date | null;
    unpublish_at: Date | null;
  }) => {
    const now = new Date();
    return (
      listing.is_published &&
      (listing.published_at === null || new Date(listing.published_at) <= now) &&
      (listing.unpublish_at === null || new Date(listing.unpublish_at) > now)
    );
  };

  /** Applies listing changes (BR-F08-39: channel restriction and `collections:publish`). */
  async function applyListings(
    context: OperationContext,
    row: CollectionRow,
    changes: {
      add_or_update?:
        | readonly {
            channel_id: string;
            is_published: boolean;
            published_at?: string | null | undefined;
            unpublish_at?: string | null | undefined;
          }[]
        | undefined;
      remove_channel_ids?: readonly string[] | undefined;
    },
  ): Promise<void> {
    const environment = environmentOf(context);
    const guard = channelGuard(deps.channels, context);
    for (const [index, item] of (changes.add_or_update ?? []).entries()) {
      const channel = await guard.resolve(
        environment.id,
        item.channel_id,
        `add_or_update[${String(index)}].channel_id`,
      );
      const [before] = await db
        .select()
        .from(schema.collectionChannelListing)
        .where(
          and(
            eq(schema.collectionChannelListing.collection_id, row.id),
            eq(schema.collectionChannelListing.channel_id, channel.id),
          ),
        );
      const published_at =
        item.published_at === undefined
          ? (before?.published_at ?? null)
          : item.published_at === null
            ? null
            : new Date(item.published_at);
      const unpublish_at =
        item.unpublish_at === undefined
          ? (before?.unpublish_at ?? null)
          : item.unpublish_at === null
            ? null
            : new Date(item.unpublish_at);
      if (published_at && unpublish_at && unpublish_at <= published_at) {
        throw invalid(`add_or_update[${String(index)}].unpublish_at`, 'must_follow_published_at');
      }
      const visible = isVisibleNow({ is_published: item.is_published, published_at, unpublish_at });
      const values = {
        is_published: item.is_published,
        published_at,
        unpublish_at,
        last_visibility: visible,
        updated_at: new Date(),
      };
      await db
        .insert(schema.collectionChannelListing)
        .values({
          environment_id: environment.id,
          collection_id: row.id,
          channel_id: channel.id,
          ...values,
        })
        .onConflictDoUpdate({
          target: [
            schema.collectionChannelListing.environment_id,
            schema.collectionChannelListing.collection_id,
            schema.collectionChannelListing.channel_id,
          ],
          set: { ...values, version: sql`${schema.collectionChannelListing.version} + 1` },
        });
      if (visible !== (before?.last_visibility ?? false)) {
        await reportVisibility(
          context,
          row,
          { channel_id: channel.id, published_at, unpublish_at },
          visible,
          'manual',
        );
      }
    }
    for (const [index, ref] of (changes.remove_channel_ids ?? []).entries()) {
      const channel = await guard.resolve(
        environment.id,
        ref,
        `remove_channel_ids[${String(index)}]`,
      );
      const [before] = await db
        .delete(schema.collectionChannelListing)
        .where(
          and(
            eq(schema.collectionChannelListing.collection_id, row.id),
            eq(schema.collectionChannelListing.channel_id, channel.id),
          ),
        )
        .returning();
      if (before?.last_visibility) {
        await reportVisibility(
          context,
          row,
          {
            channel_id: channel.id,
            published_at: before.published_at,
            unpublish_at: before.unpublish_at,
          },
          false,
          'listing_removed',
        );
      }
    }
  }

  function requirePublish(context: OperationContext) {
    if (!context.principal.permissions.has('collections:publish')) {
      throw new ApiError({
        code: 'PERMISSION_DENIED',
        details: { required: ['collections:publish'] },
      });
    }
  }

  async function createOne(input: CreateInput, context: OperationContext): Promise<CollectionRow> {
    const environment = environmentOf(context);
    const name = checkName(input.name);
    const smart = input.kind === 'smart';
    const counts = await db.execute<{ total: string; smart: string }>(sql`
      select count(*)::text as total, count(*) filter (where kind = 'smart')::text as smart
      from collection where environment_id = ${environment.id}`);
    if (Number(counts.rows[0]?.total ?? 0) >= MAX_COLLECTIONS_PER_ENVIRONMENT) {
      throw new ApiError({
        code: 'PLAN_LIMIT_EXCEEDED',
        details: { limit: MAX_COLLECTIONS_PER_ENVIRONMENT, reason: 'collections_per_environment' },
      });
    }
    if (smart && Number(counts.rows[0]?.smart ?? 0) >= MAX_SMART_COLLECTIONS_PER_ENVIRONMENT) {
      throw new ApiError({
        code: 'PLAN_LIMIT_EXCEEDED',
        details: {
          limit: MAX_SMART_COLLECTIONS_PER_ENVIRONMENT,
          reason: 'smart_collections_per_environment',
        },
      });
    }
    if (smart) {
      if (input.rule_match === undefined)
        throw new ApiError({ code: 'REQUIRED', field: 'rule_match' });
      if (input.evaluation_scope === undefined)
        throw new ApiError({ code: 'REQUIRED', field: 'evaluation_scope' });
      if (!input.rules || input.rules.length === 0)
        throw new ApiError({ code: 'REQUIRED', field: 'rules' });
      if (input.product_ids?.length) throw categoryError('COLLECTION_KIND_MISMATCH', 'product_ids');
    } else if (
      input.rules?.length ||
      input.rule_match !== undefined ||
      input.evaluation_scope !== undefined
    ) {
      throw categoryError('COLLECTION_KIND_MISMATCH', 'rules');
    }
    let slug: string;
    if (input.slug !== undefined) {
      checkSlug(input.slug);
      if (await taken('slug', environment.id, input.slug))
        throw new ApiError({ code: 'UNIQUE', field: 'slug' });
      slug = input.slug;
    } else {
      slug = await freeSlug(slugBase(name, 'collection'), (candidate) =>
        taken('slug', environment.id, candidate),
      );
    }
    if (input.channel_listings?.some((l) => l.is_published)) requirePublish(context);
    const fields = await fieldColumns(input, undefined, environment.id);
    const rules = smart
      ? await normalizeRules(input.rules ?? [], {
          environmentId: environment.id,
          scope: input.evaluation_scope ?? 'global',
        })
      : [];
    const products = productIdsOf(input.product_ids ?? [], 'product_ids');
    const facts = products.length > 0 ? await deps.products.find(products) : new Map();
    for (const [index, id] of products.entries())
      if (!facts.has(id)) throw notFound(`product_ids[${String(index)}]`);
    let row: CollectionRow | undefined;
    try {
      [row] = await db
        .insert(schema.collection)
        .values({
          sort_strategy: smart ? 'newest' : 'manual',
          ...fields,
          id: newId(),
          environment_id: environment.id,
          name,
          slug,
          kind: input.kind,
          rule_match: smart ? (input.rule_match ?? 'all') : null,
          evaluation_scope: smart ? (input.evaluation_scope ?? 'global') : null,
          created_by_type: context.principal.actor.type,
          created_by_id: context.principal.actor.id,
          ...actorColumns(context),
        })
        .returning();
    } catch (error) {
      throw uniqueViolation(error, 'slug');
    }
    if (!row) throw new ApiError({ code: 'INTERNAL' });
    if (smart) await replaceRules(environment.id, row.id, rules);
    else if (products.length > 0)
      await applyManualOrder(environment.id, row.id, products, context.principal.actor);
    if (input.translations?.length)
      await writeTranslations(environment.id, row, input.translations);
    if (input.channel_listings?.length)
      await applyListings(context, row, { add_or_update: input.channel_listings });
    await recountCollection(environment.id, row.id);
    row = await findCollection(environment.id, col(row.id));
    await writeAudit(deps.audit, context, {
      operation: 'collection.create',
      action: 'create',
      resource: { type: 'collection', id: row.id, display: row.name },
      after: row,
    });
    await emit(context, 'collection.created', row.id, await snapshotOf(row));
    if (products.length > 0) {
      await emitProductsChanged(context, row, { source: 'manual', added: products, removed: [] });
      for (const id of products)
        await deps.products.reportCollections(id, { from: [], to: [row.id] }, context);
    }
    return row;
  }

  async function updateOne(input: UpdateInput, context: OperationContext): Promise<CollectionRow> {
    const environment = environmentOf(context);
    const current = await findCollection(environment.id, input.id, { lock: true, field: 'id' });
    if (input.expected_version !== undefined)
      assertExpectedVersion(current.version, input.expected_version);
    const smart = current.kind === 'smart';
    if (
      !smart &&
      (input.rules !== undefined ||
        input.rule_match !== undefined ||
        input.evaluation_scope !== undefined)
    ) {
      throw categoryError('COLLECTION_KIND_MISMATCH', 'rules');
    }
    const changes: Partial<Insert> = await fieldColumns(input, current, environment.id);
    if (input.name !== undefined) changes.name = checkName(input.name);
    if (input.slug !== undefined && input.slug !== current.slug) {
      checkSlug(input.slug);
      if (await taken('slug', environment.id, input.slug, current.id))
        throw new ApiError({ code: 'UNIQUE', field: 'slug' });
      changes.slug = input.slug;
    }
    const nextMatch = input.rule_match ?? current.rule_match;
    const nextScope = input.evaluation_scope ?? current.evaluation_scope;
    const rulesChanged =
      smart &&
      (input.rules !== undefined ||
        nextMatch !== current.rule_match ||
        nextScope !== current.evaluation_scope);
    if (smart) {
      changes.rule_match = nextMatch;
      changes.evaluation_scope = nextScope;
    }
    let updated: CollectionRow | undefined;
    try {
      [updated] = await db
        .update(schema.collection)
        .set({
          ...changes,
          version: sql`${schema.collection.version} + 1`,
          ...actorColumns(context),
        })
        .where(eq(schema.collection.id, current.id))
        .returning();
    } catch (error) {
      throw uniqueViolation(error, 'slug');
    }
    if (!updated) throw notFound();
    if (rulesChanged) {
      if (input.rules !== undefined) {
        const rules = await normalizeRules(input.rules, {
          environmentId: environment.id,
          scope: nextScope ?? 'global',
          collectionId: current.id,
        });
        if (rules.length === 0) throw new ApiError({ code: 'REQUIRED', field: 'rules' });
        await replaceRules(environment.id, current.id, rules);
      } else if (nextScope !== current.evaluation_scope) {
        // Channel-dependent rules change meaning with the scope (BR-F08-32): they must be resubmitted.
        throw invalid('rules', 'rules_required_for_scope_change');
      } else {
        await db
          .update(schema.collection)
          .set({
            materialization_status: 'pending',
            rules_version: sql`${schema.collection.rules_version} + 1`,
            materialization_attempts: 0,
          })
          .where(eq(schema.collection.id, current.id));
      }
    }
    let translationChanges: string[] = [];
    if (input.translations?.length)
      translationChanges = await writeTranslations(environment.id, updated, input.translations);
    const after = await findCollection(environment.id, col(current.id));
    await writeAudit(deps.audit, context, {
      operation: 'collection.update',
      action: 'update',
      resource: { type: 'collection', id: after.id, display: after.name },
      before: current,
      after,
    });
    const diff = diffFields(current, after, COLLECTION_CHANGE_FIELDS);
    if (rulesChanged) diff['rules_changed'] = [false, true];
    if (translationChanges.length > 0) diff['translations'] = [null, translationChanges];
    if (Object.keys(diff).length > 0)
      await emit(context, 'collection.updated', after.id, await snapshotOf(after), diff);
    return after;
  }

  async function deleteOne(ref: string, force: boolean, context: OperationContext): Promise<void> {
    const environment = environmentOf(context);
    const row = await findCollection(environment.id, ref, { lock: true, field: 'id' });
    if (row.kind === 'manual') {
      const references = await db.execute<{ collection_id: string; name: string }>(sql`
        select distinct c.id as collection_id, c.name from collection_rule r
        join collection c on c.id = r.collection_id
        where r.environment_id = ${environment.id} and r.field = 'collection'
          and r.value -> 'ids' ? ${row.id}`);
      if (references.rows.length > 0 && !force) {
        throw new ApiError({
          code: 'DEPENDENCY',
          details: {
            references: references.rows.map((r) => ({
              module: 'F08',
              entity_type: 'collection',
              id: col(r.collection_id),
              name: r.name,
              status: null,
              count: 1,
            })),
          },
        });
      }
      await rewriteRuleValues(environment.id, 'collection', [row.id], null, context);
    }
    const members = row.kind === 'manual' ? await manualOrder(environment.id, row.id) : [];
    const snapshot = await snapshotOf(row);
    const visible = await db
      .select()
      .from(schema.collectionChannelListing)
      .where(eq(schema.collectionChannelListing.collection_id, row.id));
    await db.delete(schema.collection).where(eq(schema.collection.id, row.id));
    await writeAudit(deps.audit, context, {
      operation: 'collection.delete',
      action: 'delete',
      resource: { type: 'collection', id: row.id, display: row.name },
      before: row,
      context: { force },
    });
    for (const listing of visible) {
      if (listing.last_visibility)
        await reportVisibility(context, row, listing, false, 'listing_removed');
    }
    await emit(context, 'collection.deleted', row.id, snapshot);
    for (const id of members.slice(0, 1000))
      await deps.products.reportCollections(id, { from: [row.id], to: [] }, context);
  }

  return {
    create: (async (input, context) =>
      presentCollection(await createOne(input, context))) satisfies OperationHandler<
      typeof collectionCreate
    >,

    update: (async (input, context) =>
      presentCollection(await updateOne(input, context))) satisfies OperationHandler<
      typeof collectionUpdate
    >,

    get: (async (input, context) => {
      const environment = environmentOf(context);
      return presentCollection(await findCollection(environment.id, input.id, { field: 'id' }));
    }) satisfies OperationHandler<typeof collectionGet>,

    list: (async (input, context) => {
      const environment = environmentOf(context);
      const list = resolveList(input, LIST_SPEC);
      const cursorQuery = {
        op: 'collection.list',
        filter: input.filter ?? null,
        search: list.search,
        sort: list.sort,
        extra: [
          input.published_channel ?? null,
          input.product_id ?? null,
          input.has_rule_field ?? null,
          input.references_id ?? null,
        ],
      };
      const after = list.after ? context.cursors.verify(list.after, cursorQuery) : undefined;
      const conditions = [sql`true`];
      if (list.search) {
        const like = `%${escapeLike(list.search)}%`;
        conditions.push(sql`(name ilike ${like} or slug ilike ${like})`);
      }
      if (input.published_channel !== undefined) {
        const channel = await resolveChannel(
          environment.id,
          input.published_channel,
          'published_channel',
        );
        conditions.push(sql`exists (select 1 from collection_channel_listing l where l.collection_id = collection.id
          and l.channel_id = ${channel.id} and l.is_published
          and (l.published_at is null or l.published_at <= now()) and (l.unpublish_at is null or l.unpublish_at > now()))`);
      }
      if (input.product_id !== undefined) {
        const productId = decodePublicId('prd', input.product_id);
        if (productId === undefined) throw notFound('product_id');
        conditions.push(sql`exists (select 1 from collection_product cp where cp.collection_id = collection.id
          and cp.product_id = ${productId}::uuid and not cp.is_excluded)`);
      }
      if (input.has_rule_field !== undefined)
        conditions.push(sql`${input.has_rule_field} = any(rule_fields)`);
      if (input.references_id !== undefined) {
        const referenced = [
          decodePublicId('brd', input.references_id),
          decodePublicId('tag', input.references_id),
          decodePublicId('cat', input.references_id),
          decodePublicId('col', input.references_id),
        ].find((id) => id !== undefined);
        if (referenced === undefined) throw notFound('references_id');
        conditions.push(
          sql`exists (select 1 from collection_rule r where r.collection_id = collection.id and r.value -> 'ids' ? ${referenced})`,
        );
      }
      const extra = sql.join(conditions, sql` and `);
      const found = await db.execute<CollectionRow & { name_key: string }>(sql`
        select *, lower(name) as name_key from collection
        where environment_id = ${environment.id}
          and ${predicateToSql(list.filter, FILTER_COLUMNS)} and ${extra}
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
        const counted = await db.execute<{
          n: string;
        }>(sql`select count(*)::text as n from collection
          where environment_id = ${environment.id} and ${predicateToSql(list.filter, FILTER_COLUMNS)} and ${extra}`);
        total = Number(counted.rows[0]?.n ?? 0);
      }
      const dated = page.items.map((row) => ({
        ...row,
        created_at: new Date(row.created_at),
        updated_at: new Date(row.updated_at),
        materialized_at: row.materialized_at === null ? null : new Date(row.materialized_at),
      }));
      return {
        items: await presentCollections(dated),
        page_info: page.page_info,
        ...(total === undefined ? {} : { total_count: total }),
      };
    }) satisfies OperationHandler<typeof collectionList>,

    delete: (async (input, context) => {
      await deleteOne(input.id, input.force === true, context);
      return { deleted: true as const };
    }) satisfies OperationHandler<typeof collectionDelete>,

    bulkDelete: (async (input, context) => {
      const deleted: string[] = [];
      const errors: { index: number; code: string }[] = [];
      for (const [index, ref] of input.ids.entries()) {
        try {
          await deleteOne(ref, input.force === true, context);
          deleted.push(ref);
        } catch (error) {
          if (!(error instanceof ApiError)) throw error;
          errors.push({ index, code: error.items[0]?.code ?? 'INTERNAL' });
        }
      }
      return { deleted, errors };
    }) satisfies OperationHandler<typeof collectionBulkDelete>,

    convertKind: (async (input, context) => {
      const environment = environmentOf(context);
      const current = await findCollection(environment.id, input.id, { lock: true, field: 'id' });
      if (current.kind === input.to) throw categoryError('COLLECTION_KIND_MISMATCH', 'to');
      let after: CollectionRow;
      if (input.to === 'manual') {
        after = await freezeToManual(environment.id, current, context, context.principal.actor);
      } else {
        if (!input.rules?.length) throw new ApiError({ code: 'REQUIRED', field: 'rules' });
        if (input.rule_match === undefined)
          throw new ApiError({ code: 'REQUIRED', field: 'rule_match' });
        if (input.evaluation_scope === undefined)
          throw new ApiError({ code: 'REQUIRED', field: 'evaluation_scope' });
        const referenced = await db.execute(sql`select 1 from collection_rule
          where environment_id = ${environment.id} and field = 'collection' and value -> 'ids' ? ${current.id} limit 1`);
        if (referenced.rows.length > 0) {
          throw new ApiError({
            code: 'DEPENDENCY',
            details: {
              references: [
                {
                  module: 'F08',
                  entity_type: 'collection',
                  id: null,
                  name: null,
                  status: null,
                  count: 1,
                },
              ],
            },
          });
        }
        const total = await db.execute<{ n: string }>(
          sql`select count(*)::text as n from collection where environment_id = ${environment.id} and kind = 'smart'`,
        );
        if (Number(total.rows[0]?.n ?? 0) >= MAX_SMART_COLLECTIONS_PER_ENVIRONMENT) {
          throw new ApiError({
            code: 'PLAN_LIMIT_EXCEEDED',
            details: {
              limit: MAX_SMART_COLLECTIONS_PER_ENVIRONMENT,
              reason: 'smart_collections_per_environment',
            },
          });
        }
        const rules = await normalizeRules(input.rules, {
          environmentId: environment.id,
          scope: input.evaluation_scope,
          collectionId: current.id,
        });
        const members = await manualOrder(environment.id, current.id);
        if (input.keep_as_pins === true && members.length > MAX_COLLECTION_PINS) {
          throw categoryError('TOO_MANY_PINS', 'keep_as_pins', { limit: MAX_COLLECTION_PINS });
        }
        await db.execute(sql`delete from collection_product where collection_id = ${current.id}`);
        await db
          .update(schema.collection)
          .set({
            kind: 'smart',
            rule_match: input.rule_match,
            evaluation_scope: input.evaluation_scope,
            sort_strategy: current.sort_strategy === 'manual' ? 'newest' : current.sort_strategy,
            version: sql`${schema.collection.version} + 1`,
            ...actorColumns(context),
          })
          .where(eq(schema.collection.id, current.id));
        await replaceRules(environment.id, current.id, rules);
        if (input.keep_as_pins === true)
          await writePins(environment.id, current.id, members, context.principal.actor);
        await recountCollection(environment.id, current.id);
        after = await findCollection(environment.id, col(current.id));
        if (members.length > 0) {
          await emitProductsChanged(context, after, {
            source: 'manual',
            added: [],
            removed: input.keep_as_pins === true ? [] : members,
          });
        }
      }
      await writeAudit(deps.audit, context, {
        operation: 'collection.convert_kind',
        action: 'update',
        resource: { type: 'collection', id: after.id, display: after.name },
        before: current,
        after,
        context: { to: input.to },
      });
      await emit(context, 'collection.updated', after.id, await snapshotOf(after), {
        kind: [current.kind, after.kind],
      });
      return presentCollection(after);
    }) satisfies OperationHandler<typeof collectionConvertKind>,

    duplicate: (async (input, context) => {
      const environment = environmentOf(context);
      const source = await findCollection(environment.id, input.id, { field: 'id' });
      const copy = input.copy ?? {};
      const rules = await loadRules(source.id);
      const name = checkName(input.name ?? `${source.name} (copy)`);
      let slug: string;
      if (input.slug !== undefined) {
        checkSlug(input.slug);
        if (await taken('slug', environment.id, input.slug))
          throw new ApiError({ code: 'UNIQUE', field: 'slug' });
        slug = input.slug;
      } else {
        slug = await freeSlug(slugBase(name, 'collection'), (candidate) =>
          taken('slug', environment.id, candidate),
        );
      }
      const [row] = await db
        .insert(schema.collection)
        .values({
          id: newId(),
          environment_id: environment.id,
          name,
          slug,
          kind: source.kind,
          rule_match: source.rule_match,
          evaluation_scope: source.evaluation_scope,
          sort_strategy: source.sort_strategy,
          best_selling_window_days: source.best_selling_window_days,
          description: source.description,
          description_plaintext: source.description_plaintext,
          ...(copy.seo !== false
            ? {
                seo_title: source.seo_title,
                seo_description: source.seo_description,
                seo_keywords: source.seo_keywords,
                og_image_asset_id: source.og_image_asset_id,
                canonical_url: null,
                noindex: source.noindex,
                structured_data_overrides: source.structured_data_overrides,
                background_asset_id: source.background_asset_id,
                background_alt: source.background_alt,
              }
            : {}),
          metadata: copy.metadata === true ? source.metadata : {},
          created_by_type: context.principal.actor.type,
          created_by_id: context.principal.actor.id,
          ...actorColumns(context),
        })
        .returning();
      if (!row) throw new ApiError({ code: 'INTERNAL' });
      if (source.kind === 'smart' && copy.rules !== false) {
        await replaceRules(
          environment.id,
          row.id,
          rules.map((rule) => ({
            field: rule.field as never,
            operator: rule.operator as never,
            attribute_id: rule.attribute_id,
            channel_id: rule.channel_id,
            value: rule.value,
            is_negated: rule.is_negated,
          })),
        );
      } else if (source.kind === 'smart') {
        await db.execute(sql`update collection set rule_fields = '{}' where id = ${row.id}`);
      }
      if (source.kind === 'manual' && copy.products !== false) {
        await applyManualOrder(
          environment.id,
          row.id,
          await manualOrder(environment.id, source.id),
          context.principal.actor,
        );
      }
      if (source.kind === 'smart') {
        if (copy.pins === true || copy.exclusions === true) {
          await db.execute(sql`
            insert into collection_product (environment_id, collection_id, product_id, channel_id, source, is_pinned, is_excluded, position, added_by_type, added_by_id)
            select environment_id, ${row.id}, product_id, channel_id, source, is_pinned, is_excluded, position, added_by_type, added_by_id
            from collection_product where collection_id = ${source.id}
              and ((${copy.pins === true} and is_pinned) or (${copy.exclusions === true} and is_excluded))`);
        }
      }
      if (copy.translations !== false) {
        await db.execute(sql`
          insert into collection_translation (environment_id, collection_id, locale, name, description, description_plaintext, background_alt, seo_title, seo_description, slug, translated_by, status, source_hash)
          select environment_id, ${row.id}, locale, name, description, description_plaintext, background_alt, seo_title, seo_description, null, translated_by, status, source_hash
          from collection_translation where collection_id = ${source.id}`);
      }
      if (copy.channel_listings === true) {
        await db.execute(sql`
          insert into collection_channel_listing (environment_id, collection_id, channel_id, is_published, last_visibility)
          select environment_id, ${row.id}, channel_id, false, false from collection_channel_listing where collection_id = ${source.id}`);
      }
      await recountCollection(environment.id, row.id);
      const after = await findCollection(environment.id, col(row.id));
      await writeAudit(deps.audit, context, {
        operation: 'collection.duplicate',
        action: 'create',
        resource: { type: 'collection', id: after.id, display: after.name },
        after,
        context: { source: col(source.id) },
      });
      await emit(context, 'collection.created', after.id, await snapshotOf(after));
      return presentCollection(after);
    }) satisfies OperationHandler<typeof collectionDuplicate>,

    updateChannelListings: (async (input, context) => {
      const environment = environmentOf(context);
      requirePublish(context);
      const row = await findCollection(environment.id, input.id, { lock: true, field: 'id' });
      await applyListings(context, row, input);
      await writeAudit(deps.audit, context, {
        operation: 'collection.update_channel_listings',
        action: 'update',
        resource: { type: 'collection', id: row.id, display: row.name },
        context: {
          updated: input.add_or_update?.length ?? 0,
          removed: input.remove_channel_ids?.length ?? 0,
        },
      });
      return presentCollection(row);
    }) satisfies OperationHandler<typeof collectionUpdateChannelListings>,

    bulkPublish: (async (input, context) => {
      const environment = environmentOf(context);
      requirePublish(context);
      const updated: string[] = [];
      const errors: { index: number; code: string }[] = [];
      for (const [index, ref] of input.ids.entries()) {
        try {
          const row = await findCollection(environment.id, ref, {
            lock: true,
            field: `ids[${String(index)}]`,
          });
          await applyListings(context, row, {
            add_or_update: input.channel_ids.map((channel_id) => ({
              channel_id,
              is_published: input.is_published,
              ...(input.published_at === undefined ? {} : { published_at: input.published_at }),
            })),
          });
          updated.push(ref);
        } catch (error) {
          if (!(error instanceof ApiError)) throw error;
          errors.push({ index, code: error.items[0]?.code ?? 'INTERNAL' });
        }
      }
      await writeAudit(deps.audit, context, {
        operation: 'collection.bulk_publish',
        action: 'update',
        resource: { type: 'collection', id: newId(), display: 'bulk' },
        context: {
          updated: updated.length,
          errors: errors.length,
          is_published: input.is_published,
        },
      });
      return { updated, errors };
    }) satisfies OperationHandler<typeof collectionBulkPublish>,
  };
}

export type CollectionHandlers = ReturnType<typeof collectionHandlers>;
