import {
  ApiError,
  COLLECTION_EVENT_LISTED_PRODUCTS,
  decodePublicId,
  encodePublicId,
  type Collection,
} from '@commerce/contracts';
import { and, db, eq, inArray, schema, sql } from '@commerce/db';
import { emit, notFound, type EventContext } from '../attributes/support.js';
import { ID_PREFIX, ruleFieldsOf, type NormalizedRule } from './rules.js';

// Reads and writes of the collection tables that every collection operation shares.

export type CollectionRow = schema.CollectionRow;
export type RuleRow = schema.CollectionRuleRow;

export const col = (id: string) => encodePublicId('col', id);
export const prd = (id: string) => encodePublicId('prd', id);
export const chn = (id: string) => encodePublicId('chn', id);
const ast = (id: string | null) => (id === null ? null : encodePublicId('ast', id));
const iso = (date: Date | string | null) => (date === null ? null : new Date(date).toISOString());

/** `col_…`, `slug:` or `ext:` → the row (NOT_FOUND otherwise). */
export async function findCollection(
  environmentId: string,
  ref: string,
  options: { lock?: boolean; field?: string } = {},
): Promise<CollectionRow> {
  let where;
  if (ref.startsWith('slug:')) where = eq(schema.collection.slug, ref.slice(5));
  else if (ref.startsWith('ext:')) where = eq(schema.collection.external_reference, ref.slice(4));
  else {
    const id = decodePublicId('col', ref);
    if (id === undefined) throw notFound(options.field);
    where = eq(schema.collection.id, id);
  }
  const query = db
    .select()
    .from(schema.collection)
    .where(and(eq(schema.collection.environment_id, environmentId), where))
    .limit(1);
  const [row] = await (options.lock ? query.for('update') : query);
  if (!row) throw notFound(options.field);
  return row;
}

export const collectionSourceHash = (row: CollectionRow): string =>
  JSON.stringify([row.name, row.description_plaintext, row.seo_title, row.seo_description]);

export type ListingState = 'hidden' | 'scheduled' | 'live' | 'ended';

/** §7.1 derived state of a channel listing. */
export function listingState(
  row: {
    is_published: boolean;
    published_at: Date | string | null;
    unpublish_at: Date | string | null;
  },
  now: Date,
): ListingState {
  if (!row.is_published) return 'hidden';
  const start = row.published_at === null ? null : new Date(row.published_at);
  const end = row.unpublish_at === null ? null : new Date(row.unpublish_at);
  if (end !== null && end <= now) return 'ended';
  if (start !== null && start > now) return 'scheduled';
  return 'live';
}
export const isLive = (state: ListingState) => state === 'live';

export function rulePresentation(rule: RuleRow): Collection['rules'][number] {
  const value = rule.value === null ? null : { ...rule.value };
  const entity = (
    {
      product_type: 'product_type',
      category: 'category',
      primary_category: 'category',
      brand: 'brand',
      tag: 'tag',
      collection: 'collection',
    } as const
  )[rule.field as 'brand'] as keyof typeof ID_PREFIX | undefined;
  if (value && entity && Array.isArray(value['ids'])) {
    value['ids'] = (value['ids'] as string[]).map((id) => encodePublicId(ID_PREFIX[entity], id));
  }
  return {
    rule_id: rule.id,
    position: rule.position,
    field: rule.field as Collection['rules'][number]['field'],
    operator: rule.operator as Collection['rules'][number]['operator'],
    attribute: null,
    channel_id: rule.channel_id === null ? null : chn(rule.channel_id),
    value,
    is_negated: rule.is_negated,
  };
}

export async function presentCollections(
  rows: readonly CollectionRow[],
  now: Date = new Date(),
): Promise<Collection[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row.id);
  const [rules, listings, translations, counts] = await Promise.all([
    db
      .select()
      .from(schema.collectionRule)
      .where(inArray(schema.collectionRule.collection_id, ids))
      .orderBy(schema.collectionRule.position),
    db
      .select({
        collection_id: schema.collectionChannelListing.collection_id,
        channel_id: schema.collectionChannelListing.channel_id,
        slug: schema.channel.slug,
        is_published: schema.collectionChannelListing.is_published,
        published_at: schema.collectionChannelListing.published_at,
        unpublish_at: schema.collectionChannelListing.unpublish_at,
      })
      .from(schema.collectionChannelListing)
      .innerJoin(schema.channel, eq(schema.channel.id, schema.collectionChannelListing.channel_id))
      .where(inArray(schema.collectionChannelListing.collection_id, ids))
      .orderBy(schema.channel.slug),
    db
      .select()
      .from(schema.collectionTranslation)
      .where(inArray(schema.collectionTranslation.collection_id, ids))
      .orderBy(schema.collectionTranslation.locale),
    db.execute<{ collection_id: string; pins: string; exclusions: string }>(sql`
      select collection_id,
        count(*) filter (where is_pinned)::text as pins,
        count(*) filter (where is_excluded)::text as exclusions
      from collection_product
      where collection_id in (${sql.join(
        ids.map((id) => sql`${id}::uuid`),
        sql`, `,
      )})
      group by collection_id`),
  ]);
  const group = <T extends { collection_id: string }>(list: readonly T[]) => {
    const map = new Map<string, T[]>();
    for (const item of list) {
      const bucket = map.get(item.collection_id) ?? [];
      bucket.push(item);
      map.set(item.collection_id, bucket);
    }
    return map;
  };
  const rulesBy = group(rules);
  const listingsBy = group(listings);
  const translationsBy = group(translations);
  const countsBy = new Map(counts.rows.map((row) => [row.collection_id, row]));
  return rows.map((row) => ({
    id: col(row.id),
    name: row.name,
    slug: row.slug,
    description: row.description,
    kind: row.kind,
    rule_match: row.rule_match,
    evaluation_scope: row.evaluation_scope,
    rules: (rulesBy.get(row.id) ?? []).map(rulePresentation),
    sort_strategy: row.sort_strategy,
    best_selling_window_days: row.best_selling_window_days,
    materialization: {
      status: row.materialization_status,
      materialized_at: iso(row.materialized_at),
      rules_version: row.rules_version,
      materialized_rules_version: row.materialized_rules_version,
      error: row.materialization_error,
    },
    product_count: row.product_count,
    pins_count: Number(countsBy.get(row.id)?.pins ?? 0),
    exclusions_count: Number(countsBy.get(row.id)?.exclusions ?? 0),
    channel_listings: (listingsBy.get(row.id) ?? []).map((listing) => ({
      channel: { id: chn(listing.channel_id), slug: listing.slug },
      is_published: listing.is_published,
      published_at: iso(listing.published_at),
      unpublish_at: iso(listing.unpublish_at),
      state: listingState(listing, now),
    })),
    background_image:
      row.background_asset_id === null
        ? null
        : { asset_id: ast(row.background_asset_id) as string, alt: row.background_alt },
    seo: {
      title: row.seo_title,
      description: row.seo_description,
      keywords: row.seo_keywords ?? [],
      og_image_asset_id: ast(row.og_image_asset_id),
      canonical_url: row.canonical_url,
      noindex: row.noindex,
      structured_data_overrides: row.structured_data_overrides,
    },
    external_reference: row.external_reference,
    translations: (translationsBy.get(row.id) ?? []).map((t) => ({
      locale: t.locale,
      name: t.name,
      slug: t.slug,
      description: t.description,
      seo_title: t.seo_title,
      seo_description: t.seo_description,
      background_alt: t.background_alt,
      status: t.status,
      translated_by: t.translated_by,
      is_outdated: t.source_hash !== collectionSourceHash(row),
    })),
    metadata: row.metadata,
    private_metadata: row.private_metadata,
    version: row.version,
    created_at: new Date(row.created_at).toISOString(),
    updated_at: new Date(row.updated_at).toISOString(),
  }));
}

export async function presentCollection(row: CollectionRow): Promise<Collection> {
  const [out] = await presentCollections([row]);
  if (!out) throw new ApiError({ code: 'INTERNAL' });
  return out;
}

/** The event payload: the admin shape without private metadata. */
export async function snapshotOf(row: CollectionRow) {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- the private metadata is dropped from events
  const { private_metadata: _private, ...rest } = await presentCollection(row);
  return rest;
}

export async function loadRules(collectionId: string): Promise<RuleRow[]> {
  return db
    .select()
    .from(schema.collectionRule)
    .where(eq(schema.collectionRule.collection_id, collectionId))
    .orderBy(schema.collectionRule.position);
}

/**
 * Replaces the rules of a smart collection (BR-F08-41): the dependency index and `rules_version`
 * follow and the collection becomes `pending`; the old members stay served until the run swaps.
 */
export async function replaceRules(
  environmentId: string,
  collectionId: string,
  rules: readonly NormalizedRule[],
  extra: Partial<typeof schema.collection.$inferInsert> = {},
): Promise<void> {
  await db
    .delete(schema.collectionRule)
    .where(eq(schema.collectionRule.collection_id, collectionId));
  if (rules.length > 0) {
    await db.insert(schema.collectionRule).values(
      rules.map((rule, position) => ({
        environment_id: environmentId,
        collection_id: collectionId,
        position,
        field: rule.field,
        operator: rule.operator,
        attribute_id: rule.attribute_id,
        channel_id: rule.channel_id,
        value: rule.value,
        is_negated: rule.is_negated,
      })),
    );
  }
  await db
    .update(schema.collection)
    .set({
      rule_fields: ruleFieldsOf(rules),
      rules_version: sql`${schema.collection.rules_version} + 1`,
      materialization_status: 'pending',
      materialization_attempts: 0,
      materialization_retry_at: null,
      ...extra,
    })
    .where(eq(schema.collection.id, collectionId));
}

/** `product_count`: distinct members, channel-agnostic, exclusions removed (§5.5). */
export async function recountCollection(
  environmentId: string,
  collectionId: string,
): Promise<number> {
  const result = await db.execute<{ n: string }>(sql`
    with n as (
      select 1 from collection_product
      where environment_id = ${environmentId} and collection_id = ${collectionId}
      group by product_id having not bool_or(is_excluded))
    select count(*)::text as n from n`);
  const count = Number(result.rows[0]?.n ?? 0);
  await db.execute(sql`update collection set product_count = ${count}
    where environment_id = ${environmentId} and id = ${collectionId}`);
  return count;
}

export type ProductsChange = {
  source: 'manual' | 'materialization' | 'incremental';
  added: readonly string[];
  removed: readonly string[];
  channelIds?: readonly string[];
};

/** `collection.products_changed` (§10.1): up to 1 000 ids per side, with the counts. */
export async function emitProductsChanged(
  context: EventContext,
  collection: Pick<CollectionRow, 'id' | 'kind'>,
  change: ProductsChange,
): Promise<void> {
  if (change.added.length === 0 && change.removed.length === 0) return;
  const limit = COLLECTION_EVENT_LISTED_PRODUCTS;
  await emit(context, 'collection.products_changed', collection.id, {
    collection_id: col(collection.id),
    kind: collection.kind,
    source: change.source,
    added: change.added.slice(0, limit).map(prd),
    removed: change.removed.slice(0, limit).map(prd),
    added_count: change.added.length,
    removed_count: change.removed.length,
    channel_ids: (change.channelIds ?? []).map(chn),
    truncated: change.added.length > limit || change.removed.length > limit,
  });
}

/** Manual order: rewrites positions 1..n of the manual rows to `ordered` (adds and removes rows). */
export async function applyManualOrder(
  environmentId: string,
  collectionId: string,
  ordered: readonly string[],
  actor: { type: string; id: string | null },
): Promise<void> {
  await db.execute(sql`delete from collection_product
    where environment_id = ${environmentId} and collection_id = ${collectionId}
      and source = 'manual' and not is_excluded and not is_pinned
      ${
        ordered.length > 0
          ? sql`and product_id not in (${sql.join(
              ordered.map((id) => sql`${id}::uuid`),
              sql`, `,
            )})`
          : sql``
      }`);
  const chunk = 2000;
  for (let from = 0; from < ordered.length; from += chunk) {
    const part = ordered.slice(from, from + chunk);
    await db.execute(sql`
      insert into collection_product
        (environment_id, collection_id, product_id, channel_id, source, position, added_by_type, added_by_id)
      select ${environmentId}, ${collectionId}, v.pid, null, 'manual', v.pos, ${actor.type}, ${actor.id}::uuid
      from unnest(${sql`array[${sql.join(
        part.map((id) => sql`${id}::uuid`),
        sql`, `,
      )}]::uuid[]`}, ${sql`array[${sql.raw(part.map((_, i) => String(from + i + 1)).join(','))}]::int[]`}) as v(pid, pos)
      on conflict (environment_id, collection_id, product_id, coalesce(channel_id, '00000000-0000-0000-0000-000000000000'::uuid), source)
      do update set position = excluded.position`);
  }
}

/** The manual members in order (raw uuids). */
export async function manualOrder(environmentId: string, collectionId: string): Promise<string[]> {
  const rows = await db.execute<{ product_id: string }>(sql`
    select product_id from collection_product
    where environment_id = ${environmentId} and collection_id = ${collectionId}
      and source = 'manual' and not is_excluded and not is_pinned
    order by position asc nulls last, product_id`);
  return rows.rows.map((row) => row.product_id);
}

/** The pins of a smart collection in order (raw uuids). */
export async function pinOrder(environmentId: string, collectionId: string): Promise<string[]> {
  const rows = await db.execute<{ product_id: string }>(sql`
    select product_id from collection_product
    where environment_id = ${environmentId} and collection_id = ${collectionId} and is_pinned
    order by position asc, product_id`);
  return rows.rows.map((row) => row.product_id);
}

/** Replaces the pinned rows of a smart collection with `ordered` (dense 1..n). */
export async function writePins(
  environmentId: string,
  collectionId: string,
  ordered: readonly string[],
  actor: { type: string; id: string | null },
): Promise<void> {
  await db.execute(sql`delete from collection_product
    where environment_id = ${environmentId} and collection_id = ${collectionId} and is_pinned`);
  if (ordered.length === 0) return;
  await db.insert(schema.collectionProduct).values(
    ordered.map((productId, index) => ({
      environment_id: environmentId,
      collection_id: collectionId,
      product_id: productId,
      channel_id: null,
      source: 'manual' as const,
      is_pinned: true,
      position: index + 1,
      added_by_type: actor.type as 'user',
      added_by_id: actor.id,
    })),
  );
}
