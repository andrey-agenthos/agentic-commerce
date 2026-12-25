import {
  ApiError,
  COMPLEMENT_RELATION_TYPES,
  assertExpectedVersion,
  decodePublicId,
  encodePublicId,
  MAX_MANUAL_RELATIONS_PER_TYPE,
  MAX_RELATION_REVIEW,
  RELATION_CONFLICT_VALUES,
  RELATION_TYPE_VALUES,
  resolveFilter,
  resolveList,
  SYMMETRIC_RELATION_TYPES,
  type ListSpec,
  type Predicate,
  type ProductRelation,
  type RelationTypeValue,
  type relationApprove,
  type relationBulkCreate,
  type relationCreate,
  type relationDelete,
  type relationGet,
  type relationList,
  type relationListForProduct,
  type relationReject,
  type relationReorder,
  type relationReviewStats,
  type relationUnreject,
  type relationUpdate,
} from '@commerce/contracts';
import { and, db, eq, inArray, newId, schema, sql, type SQL } from '@commerce/db';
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
import { loadMiningSettings } from './mining.js';
import type { MerchandisingDependencies, RelationProduct } from './ports.js';
import { heldBuckets } from './review-feedback.js';

// F11 §9.1.1 relations (slice F11.2): manual edges, inverses (BR-F11-03/04), tombstones
// (BR-F11-07/08), review of suggestions and the conflict flag (BR-F11-10). Products and variants
// are F07's: they are read through the `products` port, never from their tables.

type RelationRow = schema.ProductRelationRow;
type RelationConflict = (typeof RELATION_CONFLICT_VALUES)[number];
type Insert = typeof schema.productRelation.$inferInsert;
type CreateInput = Parameters<OperationHandler<typeof relationCreate>>[0];
type UpdateInput = Parameters<OperationHandler<typeof relationUpdate>>[0];

const rel = (id: string) => encodePublicId('rel', id);
const prd = (id: string) => encodePublicId('prd', id);
const variantRef = (id: string | null) => (id === null ? null : encodePublicId('var', id));
const iso = (value: Date | string | null) =>
  value === null ? null : new Date(value).toISOString();

const COMPLEMENT = new Set<string>(COMPLEMENT_RELATION_TYPES);
const SYMMETRIC = new Set<string>(SYMMETRIC_RELATION_TYPES);

const COMPLEMENT_LIST = sql.join(
  COMPLEMENT_RELATION_TYPES.map((type) => sql`${type}`),
  sql`, `,
);

/** §8.7.3, for the row `r` of `product_relation`. */
const CONFLICTS: Record<RelationConflict, SQL> = {
  complement_and_alternative: sql`(r.status = 'active' and exists (
    select 1 from product_relation o
    where o.environment_id = r.environment_id and o.status = 'active'
      and ((o.source_product_id = r.source_product_id and o.target_product_id = r.target_product_id)
        or (o.source_product_id = r.target_product_id and o.target_product_id = r.source_product_id))
      and ((r.relation_type in (${COMPLEMENT_LIST}) and o.relation_type = 'alternative')
        or (r.relation_type = 'alternative' and o.relation_type in (${COMPLEMENT_LIST})))))`,
  substitute: sql`(r.status <> 'rejected' and r.relation_type in (${COMPLEMENT_LIST}) and exists (
    select 1 from copurchase_stat c
    where c.environment_id = r.environment_id and c.level = 'product'
      and c.antecedent_id = r.source_product_id and c.consequent_id = r.target_product_id
      and c.classification = 'substitute'))`,
  inverse_rejected: sql`(r.status = 'active' and r.relation_type in (${sql.join(
    SYMMETRIC_RELATION_TYPES.map((type) => sql`${type}`),
    sql`, `,
  )}) and exists (
    select 1 from product_relation o
    where o.environment_id = r.environment_id and o.status = 'rejected'
      and o.relation_type = r.relation_type
      and o.source_product_id = r.target_product_id and o.target_product_id = r.source_product_id))`,
};
const ANY_CONFLICT = sql`(${sql.join(Object.values(CONFLICTS), sql` or `)})`;

export const RELATION_CHANGE_FIELDS = [
  'relation_type',
  'status',
  'origin',
  'sort_order',
  'is_pinned',
  'target_variant_id',
  'channel_ids',
  'valid_from',
  'valid_until',
  'suggested_quantity',
  'reason_code',
  'rejection_reason_code',
] as const;

const LIST_SPEC: ListSpec = {
  filters: {
    source_product_id: ['eq', 'in'],
    target_product_id: ['eq', 'in'],
    relation_type: ['eq', 'in', 'nin'],
    origin: ['eq', 'in'],
    origin_detail: ['eq', 'in'],
    status: ['eq', 'in', 'nin'],
    is_pinned: ['eq'],
    score: ['gte', 'lte', 'gt', 'lt'],
    created_at: ['gte', 'lte', 'gt', 'lt'],
    rule_id: ['eq', 'in'],
    conflict: ['eq'],
    source_category_id: ['eq', 'in'],
    target_category_id: ['eq', 'in'],
  },
  sortable: ['sort_order', 'score', 'created_at', 'performance_factor'],
  defaultSort: [{ field: 'created_at', direction: 'desc' }],
};
const SORT_COLUMNS: SortColumns = {
  id: sql`id`,
  sort_order: sql`sort_order`,
  score: sql`score`,
  created_at: sql`created_at`,
  performance_factor: sql`performance_factor`,
};
const FILTER_COLUMNS: FilterColumns = {
  id: { expr: sql`id`, type: 'uuid', prefix: 'rel' },
  source_product_id: { expr: sql`source_product_id`, type: 'uuid', prefix: 'prd' },
  target_product_id: { expr: sql`target_product_id`, type: 'uuid', prefix: 'prd' },
  relation_type: { expr: sql`relation_type`, type: 'text' },
  origin: { expr: sql`origin`, type: 'text' },
  origin_detail: { expr: sql`origin_detail`, type: 'text' },
  status: { expr: sql`status`, type: 'text' },
  is_pinned: { expr: sql`is_pinned`, type: 'boolean' },
  score: { expr: sql`score`, type: 'number' },
  created_at: { expr: sql`created_at`, type: 'timestamp' },
  rule_id: { expr: sql`rule_id`, type: 'uuid', prefix: 'rlr' },
  conflict: { expr: ANY_CONFLICT, type: 'boolean' },
};

/** Filters that need another module's data become ids of products first. */
const CATEGORY_FILTERS: Readonly<Record<string, SQL>> = {
  source_category_id: sql`source_product_id`,
  target_category_id: sql`target_product_id`,
};

const actor = (context: OperationContext) => ({
  updated_by_type: context.principal.actor.type,
  updated_by_id: context.principal.actor.id,
});

async function conflictsOf(rows: readonly RelationRow[]): Promise<Map<string, RelationConflict[]>> {
  if (rows.length === 0) return new Map();
  const found = await db.execute<{ id: string } & Record<RelationConflict, boolean>>(sql`
    select r.id, ${sql.join(
      RELATION_CONFLICT_VALUES.map((key) => sql`${CONFLICTS[key]} as ${sql.identifier(key)}`),
      sql`, `,
    )}
    from product_relation r
    where r.id in (${sql.join(
      rows.map((row) => sql`${row.id}::uuid`),
      sql`, `,
    )})`);
  return new Map(
    found.rows.map((row) => [row.id, RELATION_CONFLICT_VALUES.filter((key) => row[key])]),
  );
}

export function relationHandlers(deps: MerchandisingDependencies) {
  async function present(
    environmentId: string,
    rows: readonly RelationRow[],
  ): Promise<ProductRelation[]> {
    if (rows.length === 0) return [];
    const products = await deps.products.find(
      environmentId,
      [...new Set(rows.flatMap((row) => [row.source_product_id, row.target_product_id]))],
      { includeDeleted: true },
    );
    const conflicts = await conflictsOf(rows);
    const summary = (id: string) => {
      const product: RelationProduct | undefined = products.get(id);
      return {
        id: prd(id),
        name: product?.name ?? '',
        slug: product?.slug ?? '',
        status: product?.status ?? 'deleted',
      };
    };
    return rows.map((row) => ({
      id: rel(row.id),
      source_product: summary(row.source_product_id),
      source_variant_id: variantRef(row.source_variant_id),
      target_product: summary(row.target_product_id),
      target_variant_id: variantRef(row.target_variant_id),
      relation_type: row.relation_type,
      origin: row.origin,
      origin_detail: row.origin_detail,
      origin_scores: row.origin_scores,
      status: row.status,
      score: row.score,
      confidence: row.confidence,
      sort_order: row.sort_order,
      is_pinned: row.is_pinned,
      reason_code: row.reason_code,
      reason_params: row.reason_params,
      rule_id: row.rule_id === null ? null : encodePublicId('rlr', row.rule_id),
      inverse_relation_id: row.inverse_relation_id === null ? null : rel(row.inverse_relation_id),
      channel_ids: row.channel_ids.map((id) => encodePublicId('chn', id)),
      valid_from: iso(row.valid_from),
      valid_until: iso(row.valid_until),
      suggested_quantity: row.suggested_quantity,
      reviewed_by:
        row.reviewed_by_type === null || row.reviewed_by_id === null
          ? null
          : { type: row.reviewed_by_type, id: row.reviewed_by_id },
      reviewed_at: iso(row.reviewed_at),
      review_note: row.review_note,
      rejection_reason_code: row.rejection_reason_code as ProductRelation['rejection_reason_code'],
      conflict: conflicts.get(row.id)?.includes('complement_and_alternative') === true,
      conflicts: conflicts.get(row.id) ?? [],
      performance_factor: row.performance_factor,
      version: row.version,
      created_at: new Date(row.created_at).toISOString(),
      updated_at: new Date(row.updated_at).toISOString(),
    }));
  }

  /** A list filter as SQL over the row `r`; a category filter reads its products first. */
  async function filterSql(environmentId: string, filter: Predicate | undefined): Promise<SQL> {
    if (filter === undefined) return sql`true`;
    switch (filter.kind) {
      case 'and':
      case 'or': {
        const parts: SQL[] = [];
        for (const item of filter.items) parts.push(await filterSql(environmentId, item));
        return sql`(${sql.join(parts, filter.kind === 'and' ? sql` and ` : sql` or `)})`;
      }
      case 'not':
        return sql`not ${await filterSql(environmentId, filter.item)}`;
      case 'compare': {
        const column = CATEGORY_FILTERS[filter.path];
        if (column === undefined) return predicateToSql(filter, FILTER_COLUMNS);
        const products = new Set<string>();
        for (const ref of Array.isArray(filter.value) ? filter.value : [filter.value]) {
          const id = decodePublicId('cat', String(ref));
          if (id === undefined) throw invalid(`filter.${filter.path}`, 'invalid_id');
          for (const product of await deps.products.inCategoryTree(environmentId, id)) {
            products.add(product);
          }
        }
        return sql`${column} = any(${`{${[...products].join(',')}}`}::uuid[])`;
      }
    }
  }

  const eventData = (row: RelationRow) => ({
    relation_id: rel(row.id),
    source_product_id: prd(row.source_product_id),
    target_product_id: prd(row.target_product_id),
    relation_type: row.relation_type,
    origin: row.origin,
    status: row.status,
  });

  async function find(
    environmentId: string,
    ref: string,
    options: { lock?: boolean; field?: string } = {},
  ): Promise<RelationRow> {
    const id = decodePublicId('rel', ref);
    if (id === undefined) throw notFound(options.field);
    const query = db
      .select()
      .from(schema.productRelation)
      .where(
        and(
          eq(schema.productRelation.environment_id, environmentId),
          eq(schema.productRelation.id, id),
        ),
      )
      .limit(1);
    const [row] = await (options.lock ? query.for('update') : query);
    if (!row) throw notFound(options.field);
    return row;
  }

  async function productOf(environmentId: string, ref: string, field: string): Promise<string> {
    const id = decodePublicId('prd', ref);
    if (id === undefined) throw notFound(field);
    const found = await deps.products.find(environmentId, [id]);
    if (!found.has(id)) throw notFound(field);
    return id;
  }

  /** BR-F11-05: the variant belongs to the product. */
  async function variantOf(
    environmentId: string,
    ref: string | null | undefined,
    productId: string,
    field: string,
  ): Promise<string | null> {
    if (ref === undefined || ref === null) return null;
    const id = decodePublicId('var', ref);
    if (id === undefined) throw notFound(field);
    const owners = await deps.products.variantOwners(environmentId, [id]);
    const owner = owners.get(id);
    if (owner === undefined) throw notFound(field);
    if (owner !== productId) throw invalid(field, 'variant_not_of_product');
    return id;
  }

  async function channelIds(environmentId: string, refs: readonly string[] | undefined) {
    if (refs === undefined) return undefined;
    const ids = refs.map((ref, index) => {
      const id = decodePublicId('chn', ref);
      if (id === undefined) throw notFound(`channel_ids.${String(index)}`);
      return id;
    });
    const known = await deps.channels.existing(environmentId, ids);
    ids.forEach((id, index) => {
      if (!known.has(id)) throw notFound(`channel_ids.${String(index)}`);
    });
    return [...new Set(ids)];
  }

  function validity(from: string | null | undefined, until: string | null | undefined) {
    if (from && until && new Date(until) <= new Date(from)) {
      throw invalid('valid_until', 'before_valid_from');
    }
  }

  async function findEdge(
    environmentId: string,
    edge: {
      source_product_id: string;
      source_variant_id: string | null;
      target_product_id: string;
      target_variant_id: string | null;
      relation_type: string;
    },
  ): Promise<RelationRow | undefined> {
    const [row] = await db
      .select()
      .from(schema.productRelation)
      .where(
        sql`environment_id = ${environmentId}
        and source_product_id = ${edge.source_product_id}
        and source_variant_id is not distinct from ${edge.source_variant_id}::uuid
        and target_product_id = ${edge.target_product_id}
        and target_variant_id is not distinct from ${edge.target_variant_id}::uuid
        and relation_type = ${edge.relation_type}`,
      )
      .limit(1)
      .for('update');
    return row;
  }

  async function countManual(environmentId: string, sourceId: string, type: string) {
    const counted = await db.execute<{ n: string }>(sql`
      select count(*)::text as n from product_relation
      where environment_id = ${environmentId} and source_product_id = ${sourceId}
        and relation_type = ${type} and origin = 'manual' and status = 'active'`);
    return Number(counted.rows[0]?.n ?? 0);
  }

  /** Writes one edge: a new row, or a rejected tombstone made active manual (BR-F11-07). */
  async function writeEdge(
    context: OperationContext,
    values: Omit<Insert, 'id' | 'environment_id' | 'origin' | 'origin_detail' | 'status'>,
    originDetail: 'manual' | 'api' | 'inverse',
  ): Promise<RelationRow> {
    const environment = environmentOf(context);
    const existing = await findEdge(environment.id, {
      source_product_id: values.source_product_id,
      source_variant_id: values.source_variant_id ?? null,
      target_product_id: values.target_product_id,
      target_variant_id: values.target_variant_id ?? null,
      relation_type: values.relation_type,
    });
    if (existing && existing.status !== 'rejected') {
      throw new ApiError({
        code: 'UNIQUE',
        field: 'target_product_id',
        details: { existing_id: rel(existing.id) },
      });
    }
    if (
      originDetail !== 'inverse' &&
      (await countManual(environment.id, values.source_product_id, values.relation_type)) >=
        MAX_MANUAL_RELATIONS_PER_TYPE
    ) {
      throw new ApiError({
        code: 'PLAN_LIMIT_EXCEEDED',
        details: { limit: MAX_MANUAL_RELATIONS_PER_TYPE, reason: 'manual_relations_per_type' },
      });
    }
    if (existing) {
      const [row] = await db
        .update(schema.productRelation)
        .set({
          ...values,
          origin: 'manual',
          origin_detail: originDetail,
          status: 'active',
          rejection_reason_code: null,
          reviewed_by_type: context.principal.actor.type,
          reviewed_by_id: context.principal.actor.id,
          reviewed_at: new Date(),
          version: sql`${schema.productRelation.version} + 1`,
          ...actor(context),
        })
        .where(eq(schema.productRelation.id, existing.id))
        .returning();
      if (!row) throw notFound();
      await writeAudit(deps.audit, context, {
        operation: 'relation.create',
        action: 'update',
        resource: { type: 'product_relation', id: row.id },
        before: existing,
        after: row,
      });
      await emit(
        context,
        'merchandising.relation.updated',
        row.id,
        { ...eventData(row), changed_fields: ['status', 'origin'] },
        diffFields(existing, row, RELATION_CHANGE_FIELDS),
      );
      return row;
    }
    const [row] = await db
      .insert(schema.productRelation)
      .values({
        ...values,
        id: newId(),
        environment_id: environment.id,
        origin: 'manual',
        origin_detail: originDetail,
        status: 'active',
        score: '1',
        origin_scores: { manual: 1 },
        created_by_type: context.principal.actor.type,
        created_by_id: context.principal.actor.id,
        ...actor(context),
      })
      .returning();
    if (!row) throw new ApiError({ code: 'INTERNAL' });
    await writeAudit(deps.audit, context, {
      operation: 'relation.create',
      action: 'create',
      resource: { type: 'product_relation', id: row.id },
      after: row,
    });
    await emit(context, 'merchandising.relation.created', row.id, eventData(row));
    return row;
  }

  async function link(a: string, b: string) {
    await db
      .update(schema.productRelation)
      .set({ inverse_relation_id: b })
      .where(eq(schema.productRelation.id, a));
    await db
      .update(schema.productRelation)
      .set({ inverse_relation_id: a })
      .where(eq(schema.productRelation.id, b));
  }

  async function createOne(
    input: CreateInput,
    context: OperationContext,
  ): Promise<{ relation: RelationRow; inverse: RelationRow | null }> {
    const environment = environmentOf(context);
    const type = input.relation_type;
    // BR-F11-06: mined only.
    if (type === 'frequently_bought_together') {
      throw invalid('relation_type', 'mined_only', { hint: 'complementary_pinned' });
    }
    const source = await productOf(environment.id, input.source_product_id, 'source_product_id');
    const target = await productOf(environment.id, input.target_product_id, 'target_product_id');
    const sourceVariant = await variantOf(
      environment.id,
      input.source_variant_id,
      source,
      'source_variant_id',
    );
    const targetVariant = await variantOf(
      environment.id,
      input.target_variant_id,
      target,
      'target_variant_id',
    );
    // BR-F11-02: a self-edge only as a variant upgrade.
    if (
      source === target &&
      (type !== 'upsell' ||
        sourceVariant === null ||
        targetVariant === null ||
        sourceVariant === targetVariant)
    ) {
      throw invalid('target_product_id', 'self_relation');
    }
    validity(input.valid_from, input.valid_until);
    const channels = await channelIds(environment.id, input.channel_ids);
    const shared = {
      relation_type: type,
      sort_order: input.sort_order ?? null,
      is_pinned: input.is_pinned ?? false,
      reason_code: input.reason_code ?? null,
      channel_ids: channels ?? [],
      valid_from: input.valid_from ? new Date(input.valid_from) : null,
      valid_until: input.valid_until ? new Date(input.valid_until) : null,
      suggested_quantity: input.suggested_quantity ?? null,
    };
    const relation = await writeEdge(
      context,
      {
        ...shared,
        source_product_id: source,
        source_variant_id: sourceVariant,
        target_product_id: target,
        target_variant_id: targetVariant,
      },
      // A dashboard session is the merchant at the screen; a key is an integration or agent.
      context.principal.dashboardSession === true ? 'manual' : 'api',
    );
    // BR-F11-03: symmetric types get the inverse edge unless asked not to; BR-F11-04 the rest never.
    if (!SYMMETRIC.has(type) || input.create_inverse === false || source === target) {
      return { relation, inverse: null };
    }
    const existingInverse = await findEdge(environment.id, {
      source_product_id: target,
      source_variant_id: targetVariant,
      target_product_id: source,
      target_variant_id: sourceVariant,
      relation_type: type,
    });
    if (existingInverse && existingInverse.status !== 'rejected') {
      await link(relation.id, existingInverse.id);
      return {
        relation: { ...relation, inverse_relation_id: existingInverse.id },
        inverse: existingInverse,
      };
    }
    const inverse = await writeEdge(
      context,
      {
        ...shared,
        sort_order: null,
        is_pinned: false,
        source_product_id: target,
        source_variant_id: targetVariant,
        target_product_id: source,
        target_variant_id: sourceVariant,
      },
      'inverse',
    );
    await link(relation.id, inverse.id);
    return {
      relation: { ...relation, inverse_relation_id: inverse.id },
      inverse: { ...inverse, inverse_relation_id: relation.id },
    };
  }

  async function updateOne(input: UpdateInput, context: OperationContext): Promise<RelationRow> {
    const environment = environmentOf(context);
    const current = await find(environment.id, input.id, { lock: true, field: 'id' });
    if (input.expected_version !== undefined) {
      assertExpectedVersion(current.version, input.expected_version);
    }
    const changes: Partial<Insert> = {};
    if (input.sort_order !== undefined) changes.sort_order = input.sort_order;
    if (input.is_pinned !== undefined) changes.is_pinned = input.is_pinned;
    if (input.target_variant_id !== undefined) {
      changes.target_variant_id = await variantOf(
        environment.id,
        input.target_variant_id,
        current.target_product_id,
        'target_variant_id',
      );
    }
    if (input.relation_type !== undefined && input.relation_type !== current.relation_type) {
      if (input.relation_type === 'frequently_bought_together') {
        throw invalid('relation_type', 'mined_only');
      }
      if (
        current.source_product_id === current.target_product_id &&
        input.relation_type !== 'upsell'
      ) {
        throw invalid('relation_type', 'self_relation');
      }
      changes.relation_type = input.relation_type;
    }
    if (input.channel_ids !== undefined) {
      changes.channel_ids = (await channelIds(environment.id, input.channel_ids)) ?? [];
    }
    if (input.valid_from !== undefined) {
      changes.valid_from = input.valid_from === null ? null : new Date(input.valid_from);
    }
    if (input.valid_until !== undefined) {
      changes.valid_until = input.valid_until === null ? null : new Date(input.valid_until);
    }
    validity(
      iso(changes.valid_from === undefined ? current.valid_from : changes.valid_from),
      iso(changes.valid_until === undefined ? current.valid_until : changes.valid_until),
    );
    if (input.suggested_quantity !== undefined)
      changes.suggested_quantity = input.suggested_quantity;
    if (input.reason_code !== undefined) changes.reason_code = input.reason_code;
    // BR-F11-12: a manual edit of an automated edge makes it manual (rule kept for provenance).
    if (current.origin !== 'manual') changes.origin = 'manual';
    let updated: RelationRow | undefined;
    try {
      [updated] = await db
        .update(schema.productRelation)
        .set({ ...changes, version: sql`${schema.productRelation.version} + 1`, ...actor(context) })
        .where(eq(schema.productRelation.id, current.id))
        .returning();
    } catch (error) {
      if (
        (error as { cause?: { code?: string }; code?: string }).code === '23505' ||
        (error as { cause?: { code?: string } }).cause?.code === '23505'
      ) {
        throw new ApiError({ code: 'UNIQUE', field: 'relation_type' });
      }
      throw error;
    }
    if (!updated) throw notFound();
    const diff = diffFields(current, updated, RELATION_CHANGE_FIELDS);
    await writeAudit(deps.audit, context, {
      operation: 'relation.update',
      action: 'update',
      resource: { type: 'product_relation', id: updated.id },
      before: current,
      after: updated,
    });
    if (Object.keys(diff).length > 0) {
      await emit(
        context,
        'merchandising.relation.updated',
        updated.id,
        { ...eventData(updated), changed_fields: Object.keys(diff) },
        diff,
      );
    }
    return updated;
  }

  /** Approve, reject or unreject one edge, as one result of a batch. */
  async function review(
    context: OperationContext,
    ref: string,
    apply: (row: RelationRow) => Partial<Insert> | ApiError,
    operation: string,
  ) {
    const environment = environmentOf(context);
    try {
      const current = await find(environment.id, ref, { lock: true, field: 'ids' });
      const changes = apply(current);
      if (changes instanceof ApiError) throw changes;
      const [row] = await db
        .update(schema.productRelation)
        .set({
          ...changes,
          reviewed_by_type: context.principal.actor.type,
          reviewed_by_id: context.principal.actor.id,
          reviewed_at: new Date(),
          version: sql`${schema.productRelation.version} + 1`,
          ...actor(context),
        })
        .where(eq(schema.productRelation.id, current.id))
        .returning();
      if (!row) throw notFound('ids');
      const diff = diffFields(current, row, RELATION_CHANGE_FIELDS);
      await writeAudit(deps.audit, context, {
        operation,
        action: 'update',
        resource: { type: 'product_relation', id: row.id },
        before: current,
        after: row,
      });
      await emit(
        context,
        'merchandising.relation.updated',
        row.id,
        { ...eventData(row), changed_fields: Object.keys(diff) },
        diff,
      );
      const [presented] = await present(environment.id, [row]);
      return { id: ref, relation: presented ?? null, error: null };
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      return {
        id: ref,
        relation: null,
        error: { code: error.items[0]?.code ?? 'INTERNAL', message: error.message },
      };
    }
  }

  const transition = (from: string) =>
    new ApiError({ code: 'STATE_TRANSITION', field: 'ids', details: { from } });

  const approveOne = (ref: string, context: OperationContext) =>
    review(
      context,
      ref,
      (row) => (row.status === 'suggested' ? { status: 'active' } : transition(row.status)),
      'relation.approve',
    );

  /** §8.7.1 `substitute_not_complement`: the pair of a rejected complement becomes an alternative. */
  async function makeAlternative(rejected: ProductRelation, context: OperationContext) {
    const environment = environmentOf(context);
    const existing = await db
      .select()
      .from(schema.productRelation)
      .where(
        sql`environment_id = ${environment.id} and relation_type = 'alternative'
          and status <> 'rejected'
          and source_product_id = ${decodePublicId('prd', rejected.source_product.id)}
          and target_product_id = ${decodePublicId('prd', rejected.target_product.id)}`,
      );
    if (existing.length === 0) {
      await createOne(
        {
          source_product_id: rejected.source_product.id,
          target_product_id: rejected.target_product.id,
          relation_type: 'alternative',
        },
        context,
      );
      return;
    }
    if (existing.some((row) => row.status === 'active')) return;
    for (const row of existing) await approveOne(rel(row.id), context);
  }

  return {
    list: (async (input, context) => {
      const environment = environmentOf(context);
      const list = resolveList(input, LIST_SPEC);
      const cursorQuery = { op: 'relation.list', filter: input.filter ?? null, sort: list.sort };
      const after = list.after ? context.cursors.verify(list.after, cursorQuery) : undefined;
      const where = await filterSql(environment.id, list.filter);
      const found = await db.execute<RelationRow>(sql`
        select * from product_relation r
        where environment_id = ${environment.id}
          and ${where}
          and ${after ? keysetWhere(list.sort, after, SORT_COLUMNS) : sql`true`}
        order by ${orderBy(list.sort, SORT_COLUMNS)}
        limit ${list.first + 1}`);
      const page = buildPage(found.rows, list, cursorQuery, context.cursors);
      let total: number | undefined;
      if (list.includeTotal) {
        const counted = await db.execute<{ n: string }>(sql`
          select count(*)::text as n from product_relation r
          where environment_id = ${environment.id} and ${where}`);
        total = Number(counted.rows[0]?.n ?? 0);
      }
      return {
        items: await present(environment.id, page.items),
        page_info: page.page_info,
        ...(total === undefined ? {} : { total_count: total }),
      };
    }) satisfies OperationHandler<typeof relationList>,

    get: (async (input, context) => {
      const environment = environmentOf(context);
      const [out] = await present(environment.id, [
        await find(environment.id, input.id, { field: 'id' }),
      ]);
      return out as ProductRelation;
    }) satisfies OperationHandler<typeof relationGet>,

    listForProduct: (async (input, context) => {
      const environment = environmentOf(context);
      const product = await productOf(environment.id, input.product_id, 'product_id');
      const statuses = ['active'];
      if (input.include_suggested === true) statuses.push('suggested');
      if (input.include_rejected === true) statuses.push('rejected');
      const channel =
        input.channel_id === undefined
          ? undefined
          : (await channelIds(environment.id, [input.channel_id]))?.[0];
      const rows = await db
        .select()
        .from(schema.productRelation)
        .where(
          sql`environment_id = ${environment.id} and source_product_id = ${product}
          and status in (${sql.join(
            statuses.map((status) => sql`${status}`),
            sql`, `,
          )})
          ${channel === undefined ? sql`` : sql`and (cardinality(channel_ids) = 0 or ${channel}::uuid = any(channel_ids))`}`,
        )
        .orderBy(sql`is_pinned desc, sort_order asc nulls last, score desc, target_product_id asc`);
      const presented = await present(environment.id, rows);
      const byType = Object.fromEntries(
        RELATION_TYPE_VALUES.map((type) => [type, [] as ProductRelation[]]),
      ) as Record<RelationTypeValue, ProductRelation[]>;
      for (const relation of presented) byType[relation.relation_type].push(relation);
      return {
        by_type: byType,
        counts: Object.fromEntries(
          RELATION_TYPE_VALUES.map((type) => [type, byType[type].length]),
        ) as Record<RelationTypeValue, number>,
      };
    }) satisfies OperationHandler<typeof relationListForProduct>,

    create: (async (input, context) => {
      const environment = environmentOf(context);
      const created = await createOne(input, context);
      const [relation] = await present(environment.id, [created.relation]);
      const [inverse] = created.inverse ? await present(environment.id, [created.inverse]) : [];
      return { relation: relation as ProductRelation, inverse: inverse ?? null };
    }) satisfies OperationHandler<typeof relationCreate>,

    bulkCreate: (async (input, context) => {
      const environment = environmentOf(context);
      const results = [];
      for (const [index, item] of input.items.entries()) {
        try {
          const created = await db.transaction(() => createOne(item, context));
          const [relation] = await present(environment.id, [created.relation]);
          results.push({ index, relation: relation ?? null, error: null });
        } catch (error) {
          if (!(error instanceof ApiError)) throw error;
          results.push({
            index,
            relation: null,
            error: { code: error.items[0]?.code ?? 'INTERNAL', message: error.message },
          });
        }
      }
      return { results };
    }) satisfies OperationHandler<typeof relationBulkCreate>,

    update: (async (input, context) => {
      const environment = environmentOf(context);
      const [out] = await present(environment.id, [await updateOne(input, context)]);
      return out as ProductRelation;
    }) satisfies OperationHandler<typeof relationUpdate>,

    reorder: (async (input, context) => {
      const environment = environmentOf(context);
      const source = await productOf(environment.id, input.source_product_id, 'source_product_id');
      const ids = input.ordered_ids.map((ref, index) => {
        const id = decodePublicId('rel', ref);
        if (id === undefined) throw notFound(`ordered_ids.${String(index)}`);
        return id;
      });
      if (new Set(ids).size !== ids.length) throw invalid('ordered_ids', 'duplicate');
      const rows = await db
        .select()
        .from(schema.productRelation)
        .where(
          and(
            eq(schema.productRelation.environment_id, environment.id),
            inArray(schema.productRelation.id, ids),
          ),
        )
        .for('update');
      const byId = new Map(rows.map((row) => [row.id, row]));
      ids.forEach((id, index) => {
        const row = byId.get(id);
        if (row?.source_product_id !== source || row.relation_type !== input.relation_type) {
          throw invalid(`ordered_ids.${String(index)}`, 'not_of_source_and_type');
        }
      });
      const out: RelationRow[] = [];
      for (const [index, id] of ids.entries()) {
        const current = byId.get(id) as RelationRow;
        if (current.sort_order === index) {
          out.push(current);
          continue;
        }
        const [row] = await db
          .update(schema.productRelation)
          .set({
            sort_order: index,
            ...(current.origin === 'manual' ? {} : { origin: 'manual' as const }),
            version: sql`${schema.productRelation.version} + 1`,
            ...actor(context),
          })
          .where(eq(schema.productRelation.id, id))
          .returning();
        if (!row) throw notFound();
        out.push(row);
        await emit(
          context,
          'merchandising.relation.updated',
          row.id,
          { ...eventData(row), changed_fields: ['sort_order'] },
          { sort_order: [current.sort_order, index] },
        );
      }
      await writeAudit(deps.audit, context, {
        operation: 'relation.reorder',
        action: 'update',
        resource: { type: 'product', id: source },
        context: { relation_type: input.relation_type, ordered_ids: input.ordered_ids },
      });
      return { items: await present(environment.id, out) };
    }) satisfies OperationHandler<typeof relationReorder>,

    delete: (async (input, context) => {
      const environment = environmentOf(context);
      const row = await find(environment.id, input.id, { lock: true, field: 'id' });
      const cascade = input.cascade_inverse !== false;
      const inverse =
        cascade && row.inverse_relation_id !== null
          ? await db
              .select()
              .from(schema.productRelation)
              .where(eq(schema.productRelation.id, row.inverse_relation_id))
              .for('update')
              .then((found) => found[0])
          : undefined;
      let result: 'deleted' | 'tombstoned' = 'deleted';
      for (const target of [row, inverse]) {
        if (target === undefined) continue;
        // BR-F11-08: an automated edge becomes a tombstone; a manual one is deleted.
        if (target.origin === 'manual') {
          await db.delete(schema.productRelation).where(eq(schema.productRelation.id, target.id));
          await writeAudit(deps.audit, context, {
            operation: 'relation.delete',
            action: 'delete',
            resource: { type: 'product_relation', id: target.id },
            before: target,
          });
          await emit(context, 'merchandising.relation.deleted', target.id, eventData(target));
        } else {
          const [tombstone] = await db
            .update(schema.productRelation)
            .set({
              status: 'rejected',
              rejection_reason_code: 'other',
              reviewed_by_type: context.principal.actor.type,
              reviewed_by_id: context.principal.actor.id,
              reviewed_at: new Date(),
              version: sql`${schema.productRelation.version} + 1`,
              ...actor(context),
            })
            .where(eq(schema.productRelation.id, target.id))
            .returning();
          if (!tombstone) throw notFound();
          if (target === row) result = 'tombstoned';
          await writeAudit(deps.audit, context, {
            operation: 'relation.delete',
            action: 'update',
            resource: { type: 'product_relation', id: target.id },
            before: target,
            after: tombstone,
          });
          await emit(
            context,
            'merchandising.relation.updated',
            tombstone.id,
            { ...eventData(tombstone), changed_fields: ['status'] },
            { status: [target.status, 'rejected'] },
          );
        }
      }
      return { result };
    }) satisfies OperationHandler<typeof relationDelete>,

    approve: (async (input, context) => {
      if ((input.ids === undefined) === (input.filter === undefined)) {
        throw invalid('ids', 'ids_or_filter');
      }
      let ids = input.ids ?? [];
      let remaining = 0;
      if (input.filter !== undefined) {
        const environment = environmentOf(context);
        const where = await filterSql(environment.id, resolveFilter(input.filter, LIST_SPEC));
        const found = await db.execute<{ id: string; n: number }>(sql`
          select id, count(*) over ()::int as n from product_relation r
          where environment_id = ${environment.id} and status = 'suggested' and ${where}
          order by score desc, id limit ${MAX_RELATION_REVIEW}`);
        ids = found.rows.map((row) => rel(row.id));
        remaining = (found.rows[0]?.n ?? 0) - ids.length;
      }
      return { results: await sequential(ids, (ref) => approveOne(ref, context)), remaining };
    }) satisfies OperationHandler<typeof relationApprove>,

    reject: (async (input, context) => ({
      results: await sequential(input.ids, async (ref) => {
        const result = await review(
          context,
          ref,
          (row) =>
            row.status === 'rejected'
              ? transition(row.status)
              : {
                  status: 'rejected',
                  rejection_reason_code: input.rejection_reason_code,
                  review_note: input.note ?? null,
                },
          'relation.reject',
        );
        if (
          input.create_alternative === true &&
          result.relation !== null &&
          COMPLEMENT.has(result.relation.relation_type)
        ) {
          await makeAlternative(result.relation, context);
        }
        return result;
      }),
    })) satisfies OperationHandler<typeof relationReject>,

    reviewStats: (async (_input, context) => {
      const environment = environmentOf(context);
      const { rows } = await db.execute<{
        origin_detail: ProductRelation['origin_detail'];
        suggested: number;
        approved: number;
        rejected: number;
      }>(sql`
        select origin_detail,
               count(*) filter (where status = 'suggested')::int as suggested,
               count(*) filter (where status = 'active' and reviewed_at is not null)::int as approved,
               count(*) filter (where status = 'rejected' and reviewed_at is not null)::int as rejected
          from product_relation
         where environment_id = ${environment.id}
           and origin_detail in ('rule', 'copurchase', 'coview', 'embedding_similarity', 'llm')
         group by origin_detail order by origin_detail`);
      const { feedback } = await loadMiningSettings();
      const held = await heldBuckets(deps, environment.id, feedback);
      return { sources: rows, held_buckets: held.size };
    }) satisfies OperationHandler<typeof relationReviewStats>,

    unreject: (async (input, context) => ({
      results: await sequential(input.ids, (ref) =>
        review(
          context,
          ref,
          (row) =>
            row.status === 'rejected'
              ? { status: 'suggested', rejection_reason_code: null }
              : transition(row.status),
          'relation.unreject',
        ),
      ),
    })) satisfies OperationHandler<typeof relationUnreject>,
  };
}

async function sequential<T, R>(items: readonly T[], run: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (const item of items) out.push(await run(item));
  return out;
}
