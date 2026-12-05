import { ApiError, attributeError, decodePublicId, encodePublicId } from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import type { OperationContext } from '../gateway/handlers.js';
import type { ReferenceEntity, ReferenceTarget, ReferenceTargets } from './ports.js';
import { slugBase, freeSlug } from './rules.js';
import { emit, environmentOf, valueEventData, type EventContext } from './support.js';

// F06 §5.13.11–12 and §8.2: reference values. A reference value is one shared `attribute_value`
// row per (attribute, target), created the first time a target is assigned. Its `name` and `slug`
// cache the target's, are refreshed when the target changes (§10.3) and the row goes with the
// target. The owners of the targets (F07, F08, F21) plug in through `ReferenceTargets`.

type AttributeRow = schema.AttributeRow;
type ValueRow = schema.AttributeValueRow;

export type ReferenceOwner = {
  kind: 'product' | 'variant' | 'page';
  id: string;
  /** A variant's product, for the self reference rule. */
  productId?: string | undefined;
};

const REFERENCE_COLUMN = {
  product: 'reference_product_id',
  product_variant: 'reference_variant_id',
  category: 'reference_category_id',
  collection: 'reference_collection_id',
  page: 'reference_page_id',
  brand: 'reference_brand_id',
} as const satisfies Record<ReferenceEntity, keyof ValueRow>;

export const REFERENCE_PREFIX = {
  product: 'prd',
  product_variant: 'var',
  category: 'cat',
  collection: 'col',
  page: 'pag',
  brand: 'brd',
} as const satisfies Record<ReferenceEntity, string>;

type ReferenceAttribute = Pick<
  AttributeRow,
  'id' | 'slug' | 'input_type' | 'input_config' | 'entity_type' | 'reference_type_ids'
>;

// ---------------------------------------------------------------------------------------------
// Validation (§8.2)

export type ReferenceContext = {
  attribute: ReferenceAttribute;
  /** Where errors point: `attributes[1].reference`. */
  field: string;
  targets: ReferenceTargets;
  owner: ReferenceOwner;
};

const attributeRef = (attribute: ReferenceAttribute) => ({
  id: encodePublicId('atr', attribute.id),
  slug: attribute.slug,
});

function isSelf(entity: ReferenceEntity, owner: ReferenceOwner, target: ReferenceTarget): boolean {
  switch (entity) {
    case 'product':
      return owner.kind === 'product' && owner.id === target.id;
    case 'product_variant': {
      // A product's own variants, and a variant's siblings (the same product).
      const product = owner.kind === 'product' ? owner.id : owner.productId;
      return product !== undefined && target.productId === product;
    }
    case 'page':
      return owner.kind === 'page' && owner.id === target.id;
    case 'category':
    case 'collection':
    case 'brand':
      return false;
  }
}

/**
 * The targets an input names, in input order and without repeats. Throws the §9.6 errors:
 * `REFERENCE_TARGET_NOT_FOUND`, `REFERENCE_TARGET_NOT_ALLOWED`, `SELF_REFERENCE`, `TOO_MANY_VALUES`.
 * An empty input clears (an empty list).
 */
export async function validateReferences(
  ctx: ReferenceContext,
  raw: unknown,
): Promise<ReferenceTarget[]> {
  const { attribute } = ctx;
  const entity = attribute.entity_type;
  if (entity === null) throw new ApiError({ code: 'INTERNAL' });
  const multi = attribute.input_type === 'multi_reference';
  const bad = (reason: string) =>
    new ApiError({
      code: 'INVALID',
      field: ctx.field,
      details: { reason, attribute: attributeRef(attribute) },
    });

  let refs: unknown[];
  if (raw === null || raw === undefined || raw === '') return [];
  if (typeof raw !== 'object' || Array.isArray(raw)) throw bad('not_a_reference');
  const body = raw as { id?: unknown; ids?: unknown };
  if (multi) {
    if (body.ids === undefined || !Array.isArray(body.ids)) throw bad('ids_required');
    refs = body.ids;
  } else {
    if (body.id === undefined || body.id === null || body.id === '') return [];
    refs = [body.id];
  }
  if (refs.some((ref) => typeof ref !== 'string' || ref === '')) throw bad('not_a_reference');

  const config = attribute.input_config;
  const max = multi ? Number(config['max_values'] ?? 100) : 1;
  const targets: ReferenceTarget[] = [];
  for (const ref of refs as string[]) {
    const target = await ctx.targets.resolve(entity, ref);
    if (!target) {
      throw attributeError('REFERENCE_TARGET_NOT_FOUND', ctx.field, {
        attribute: attributeRef(attribute),
        reference: ref,
      });
    }
    if (targets.some((known) => known.id === target.id)) continue;
    if (
      attribute.reference_type_ids.length > 0 &&
      (target.typeId === null || !attribute.reference_type_ids.includes(target.typeId))
    ) {
      throw attributeError('REFERENCE_TARGET_NOT_ALLOWED', ctx.field, {
        attribute: attributeRef(attribute),
        reference: ref,
      });
    }
    if (config['allow_self_reference'] !== true && isSelf(entity, ctx.owner, target)) {
      throw attributeError('SELF_REFERENCE', ctx.field, { attribute: attributeRef(attribute) });
    }
    targets.push(target);
  }
  if (targets.length > max) {
    throw attributeError('TOO_MANY_VALUES', ctx.field, {
      attribute: attributeRef(attribute),
      max,
    });
  }
  return targets;
}

/**
 * The targets a shopper may see in `channel` (BR-F06-39): the storefront output of a reference
 * leaves out the unpublished page, product or collection (AC-F06-50). Order is kept.
 */
export async function visibleTargets<T extends { id: string }>(
  targets: ReferenceTargets,
  entity: ReferenceEntity,
  candidates: readonly T[],
  channel: string,
): Promise<T[]> {
  if (candidates.length === 0) return [];
  const visible = await targets.visibleIn(
    entity,
    candidates.map((candidate) => candidate.id),
    channel,
  );
  return candidates.filter((candidate) => visible.has(candidate.id));
}

// ---------------------------------------------------------------------------------------------
// Shared rows

const MAX_NAME = 255;
const cap = (name: string): string => Array.from(name).slice(0, MAX_NAME).join('') || '…';

async function rowsFor(
  environmentId: string,
  attributeId: string,
  entity: ReferenceEntity,
  ids: readonly string[],
): Promise<ValueRow[]> {
  if (ids.length === 0) return [];
  const column = sql.raw(REFERENCE_COLUMN[entity]);
  const found = await db.execute<ValueRow>(
    sql`select * from attribute_value where environment_id = ${environmentId}
      and attribute_id = ${attributeId} and ${column} in (${sql.join(
        ids.map((id) => sql`${id}::uuid`),
        sql`, `,
      )})`,
  );
  return found.rows;
}

/**
 * The shared row of each target, created on first use (§8.2 `get_or_create_shared_reference_row`).
 * Rows come back in the order of `targets`. `attribute.value_count` follows the rows created.
 */
export async function ensureReferenceRows(
  context: OperationContext,
  attribute: ReferenceAttribute,
  targets: readonly ReferenceTarget[],
): Promise<ValueRow[]> {
  const environment = environmentOf(context);
  const entity = attribute.entity_type;
  if (entity === null) throw new ApiError({ code: 'INTERNAL' });
  const column = REFERENCE_COLUMN[entity];
  const byTarget = (row: ValueRow) => row[column];
  const existing = new Map(
    (
      await rowsFor(
        environment.id,
        attribute.id,
        entity,
        targets.map((target) => target.id),
      )
    ).map((row) => [byTarget(row), row]),
  );
  let created = 0;
  for (const target of targets) {
    if (existing.has(target.id)) continue;
    const slug = await freeSlug(slugBase(target.slug, 'reference'), async (candidate) => {
      const taken = await db.execute(
        sql`select 1 from attribute_value where environment_id = ${environment.id}
          and attribute_id = ${attribute.id} and slug = ${candidate} limit 1`,
      );
      return taken.rows.length > 0;
    });
    const [row] = await db
      .insert(schema.attributeValue)
      .values({
        environment_id: environment.id,
        attribute_id: attribute.id,
        value_kind: attribute.input_type,
        name: cap(target.name),
        slug,
        [column]: target.id,
        created_by_type: context.principal.actor.type,
        created_by_id: context.principal.actor.id,
        updated_by_type: context.principal.actor.type,
        updated_by_id: context.principal.actor.id,
      })
      .onConflictDoNothing()
      .returning();
    if (row) {
      created += 1;
      existing.set(target.id, row);
      await emit(context, 'attribute.value.created', row.id, {
        attribute: attributeRef(attribute),
        value: valueEventData(row),
        source: 'reference',
      });
    } else {
      // A concurrent assignment created it between the lookup and the insert.
      const [again] = await rowsFor(environment.id, attribute.id, entity, [target.id]);
      if (!again) throw new ApiError({ code: 'CONFLICT' });
      existing.set(target.id, again);
    }
  }
  if (created > 0) {
    await db.execute(
      sql`update attribute set value_count = value_count + ${created}, updated_at = now()
        where id = ${attribute.id}`,
    );
  }
  return targets.map((target) => existing.get(target.id) as ValueRow);
}

// ---------------------------------------------------------------------------------------------
// Reacting to the targets (§10.3). The consumers of F07, F08 and F21 events call these inside
// the scope of the event's environment.

export type SyncContext = EventContext & { environmentId: string };

/** The context a consumer runs with: the system acts, correlated with the event that caused it. */
export const syncContext = (environmentId: string, correlationId: string): SyncContext => ({
  environmentId,
  requestId: correlationId,
  principal: { actor: { type: 'system', id: null } },
});

type RowWithAttribute = ValueRow & { attr_slug: string };

async function rowsOfTargets(
  environmentId: string,
  entity: ReferenceEntity,
  ids: readonly string[],
): Promise<RowWithAttribute[]> {
  if (ids.length === 0) return [];
  const column = sql.raw(`v.${REFERENCE_COLUMN[entity]}`);
  const found = await db.execute<RowWithAttribute>(
    sql`select v.*, a.slug as attr_slug from attribute_value v
      join attribute a on a.id = v.attribute_id
      where v.environment_id = ${environmentId} and ${column} in (${sql.join(
        ids.map((id) => sql`${id}::uuid`),
        sql`, `,
      )})`,
  );
  return found.rows;
}

/**
 * A target was renamed or re-slugged (`product.updated` …): the cached name and slug follow, the
 * old slug is kept so filter URLs still work, and `attribute.value.updated` is emitted.
 * Returns the rows that changed.
 */
export async function refreshReferenceRows(
  context: SyncContext,
  entity: ReferenceEntity,
  current: readonly ReferenceTarget[],
): Promise<ValueRow[]> {
  const facts = new Map(current.map((target) => [target.id, target]));
  const rows = await rowsOfTargets(context.environmentId, entity, [...facts.keys()]);
  const changed: ValueRow[] = [];
  for (const row of rows) {
    const target = facts.get(row[REFERENCE_COLUMN[entity]] ?? '');
    if (!target) continue;
    const name = cap(target.name);
    let slug = row.slug;
    let previous = row.previous_slugs;
    const wanted = slugBase(target.slug, 'reference');
    if (slug !== wanted && slug !== null) {
      const free = await freeSlug(wanted, async (candidate) => {
        if (candidate === slug) return false;
        const taken = await db.execute(
          sql`select 1 from attribute_value where environment_id = ${context.environmentId}
            and attribute_id = ${row.attribute_id} and slug = ${candidate} and id <> ${row.id} limit 1`,
        );
        return taken.rows.length > 0;
      });
      if (free !== slug) {
        previous = [slug, ...previous.filter((old) => old !== free)].slice(0, 10);
        slug = free;
      }
    }
    if (name === row.name && slug === row.slug) continue;
    const [updated] = await db
      .update(schema.attributeValue)
      .set({
        name,
        slug,
        previous_slugs: previous,
        version: sql`${schema.attributeValue.version} + 1`,
        updated_by_type: context.principal.actor.type as 'system',
        updated_by_id: context.principal.actor.id,
      })
      .where(sql`${schema.attributeValue.id} = ${row.id}`)
      .returning();
    if (!updated) continue;
    changed.push(updated);
    await emit(
      context,
      'attribute.value.updated',
      updated.id,
      {
        attribute: { id: encodePublicId('atr', row.attribute_id), slug: row.attr_slug },
        value: valueEventData(updated),
      },
      {
        ...(name === row.name ? {} : { name: [row.name, name] }),
        ...(slug === row.slug ? {} : { slug: [row.slug, slug] }),
      },
    );
  }
  return changed;
}

async function deleteRows(
  context: SyncContext,
  rows: readonly RowWithAttribute[],
  reason: 'reference_target_deleted' | 'gc',
): Promise<number> {
  for (const row of rows) {
    await db.execute(sql`delete from attribute_value where id = ${row.id}`);
    await db.execute(
      sql`update attribute set value_count = greatest(value_count - 1, 0), updated_at = now()
        where id = ${row.attribute_id}`,
    );
    await emit(context, 'attribute.value.deleted', row.id, {
      attribute: { id: encodePublicId('atr', row.attribute_id), slug: row.attr_slug },
      value: { id: encodePublicId('atv', row.id), slug: row.slug, name: row.name },
      reason,
      affected: { products: row.usage_count, variants: 0, pages: 0 },
    });
  }
  return rows.length;
}

/**
 * Targets were purged (`product.deleted`, `category.deleted` …): the shared rows go, and with
 * them the assignments that held them. Emits `attribute.value.deleted` with
 * `reason: reference_target_deleted`. Returns how many rows were removed.
 */
export async function purgeReferenceTargets(
  context: SyncContext,
  entity: ReferenceEntity,
  ids: readonly string[],
): Promise<number> {
  return deleteRows(
    context,
    await rowsOfTargets(context.environmentId, entity, ids),
    'reference_target_deleted',
  );
}

/**
 * The nightly sweep: reference rows no owner holds (`usage_count = 0`) and that are older than
 * `olderThanMs` (so a row created a moment ago for an assignment in flight stays). Emits
 * `attribute.value.deleted` with `reason: gc`.
 */
export async function collectOrphanReferenceRows(
  context: SyncContext,
  options: { olderThanMs?: number } = {},
): Promise<number> {
  const age = options.olderThanMs ?? 24 * 60 * 60 * 1000;
  const found = await db.execute<RowWithAttribute>(
    sql`select v.*, a.slug as attr_slug from attribute_value v
      join attribute a on a.id = v.attribute_id
      where v.environment_id = ${context.environmentId}
        and v.value_kind in ('reference', 'multi_reference') and v.usage_count = 0
        and v.created_at < now() - (${age} * interval '1 millisecond')`,
  );
  return deleteRows(context, found.rows, 'gc');
}

/** `prd_…` for a raw target id of an entity. */
export const publicTargetId = (entity: ReferenceEntity, id: string): string =>
  encodePublicId(REFERENCE_PREFIX[entity], id);
export const targetIdOf = (entity: ReferenceEntity, publicId: string): string | undefined =>
  decodePublicId(REFERENCE_PREFIX[entity], publicId);
