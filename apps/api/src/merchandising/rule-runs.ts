import { randomUUID } from 'node:crypto';
import {
  ApiError,
  encodePublicId,
  MAX_RULE_EDGES,
  type MatchCondition,
  type MerchandisingJobRun,
} from '@commerce/contracts';
import { db, newId, runCrossEnv, runInScope, schema, sql } from '@commerce/db';
import { emit, type EventContext } from '../attributes/support.js';
import {
  chooseTargetVariants,
  loadCatalogue,
  nextValueOf,
  scorePair,
  targetsFor,
  type Availability,
  type Candidate,
  type RuleSpec,
  type Unit,
} from './rule-engine.js';
import type { MerchandisingDependencies } from './ports.js';
import { assertEdgeRoom, checkRunning, RunCancelled } from './run-control.js';

// F11 §8.3.2 materialization and the rule job queue (slice F11.4). `relation_rule_run` rows are
// the queue: activation, rule changes, `relation_rule.run`, product changes and the nightly pass
// insert `queued` runs; the `merchandising.rules` job claims and runs them. A run is one
// transaction: its edges appear all at once or not at all.

export const MERCHANDISING_RULES_JOB = 'merchandising.rules';
/** Full runs of every active rule at most once per this interval (the "nightly" pass). */
const NIGHTLY_MS = 24 * 60 * 60 * 1000;
/** Runs one tick works through in one environment. */
const RUNS_PER_TICK = 20;
/** Per-edge events up to this many changes; above it one `merchandising.relations.bulk_changed`. */
const EDGE_EVENT_LIMIT = 100;
const SYSTEM = { type: 'system', id: null } as const;

type RuleRow = schema.RelationRuleRow;
type RunRow = schema.RelationRuleRunRow;
type RelationRow = schema.ProductRelationRow;
type Insert = typeof schema.productRelation.$inferInsert;

const rlr = (id: string) => encodePublicId('rlr', id);
const mjr = (id: string) => encodePublicId('mjr', id);
const prd = (id: string) => encodePublicId('prd', id);
const iso = (value: Date | string | null) =>
  value === null ? null : new Date(value).toISOString();

export const systemContext = (): EventContext => ({
  requestId: `req_${randomUUID()}`,
  principal: { actor: SYSTEM },
});

export function specOf(row: RuleRow): RuleSpec {
  return {
    id: row.id,
    name: row.name,
    relation_type: row.relation_type,
    priority: row.priority,
    source_selector: row.source_selector,
    target_selector: row.target_selector,
    match_conditions: row.match_conditions as MatchCondition[],
    match_mode: row.match_mode,
    min_match_score: Number(row.min_match_score),
    ranking: row.ranking as RuleSpec['ranking'],
    max_targets_per_source: row.max_targets_per_source,
    max_targets_per_category: row.max_targets_per_category,
    target_variant_strategy: row.target_variant_strategy,
    variant_match_attributes: row.variant_match_attributes,
    apply_per_source_variant: row.apply_per_source_variant,
    bidirectional: row.bidirectional,
    output_status: row.output_status,
    channel_ids: row.channel_ids,
    reason_code: row.reason_code,
  };
}

export function presentRun(row: RunRow): MerchandisingJobRun {
  const scope = row.scope as { full?: boolean; product_ids?: string[] };
  return {
    id: mjr(row.id),
    job_type: row.job_type,
    rule_id: row.rule_id === null ? null : rlr(row.rule_id),
    trigger: row.trigger,
    scope: {
      ...(scope.full === undefined ? {} : { full: scope.full }),
      ...(scope.product_ids === undefined ? {} : { product_ids: scope.product_ids.map(prd) }),
    },
    status: row.status,
    progress: Number(row.progress),
    stats: row.stats,
    cost: row.cost,
    error: row.error,
    started_at: iso(row.started_at),
    completed_at: iso(row.completed_at),
    created_at: new Date(row.created_at).toISOString(),
  };
}

/** Data of `merchandising.job.*` events, for every job type (F11.6 mining uses it too). */
export const jobEventData = (row: RunRow) => ({
  job_run_id: mjr(row.id),
  job_type: row.job_type,
  rule_id: row.rule_id === null ? null : rlr(row.rule_id),
  trigger: row.trigger,
  stats: row.stats,
  cost: row.cost,
});

export type RunScope = { full: true } | { product_ids: string[] };

/** Queues a materialization (emits `merchandising.job.started`). */
export async function queueRun(
  context: EventContext,
  rule: { id: string } | null,
  trigger: RunRow['trigger'],
  scope: RunScope,
): Promise<RunRow> {
  const actor = context.principal.actor;
  const [row] = await db
    .insert(schema.relationRuleRun)
    .values({
      id: newId(),
      job_type: 'rule_materialization',
      rule_id: rule?.id ?? null,
      trigger,
      scope,
      status: 'queued',
      created_by_type: actor.type as RunRow['created_by_type'],
      created_by_id: actor.id,
    })
    .returning();
  if (!row) throw new ApiError({ code: 'INTERNAL' });
  await emit(context, 'merchandising.job.started', row.id, jobEventData(row));
  return row;
}

/**
 * Product changes (§8.3.2 incremental triggers): one queued run of every active rule for the
 * changed products, merged into a run already queued for them (≤ 500 products). The run also
 * covers the sources the changed products are targets of (`affectedSources`).
 */
export async function queueProductChanges(productIds: readonly string[]): Promise<number> {
  if (productIds.length === 0) return 0;
  const unique = [...new Set(productIds)];
  const ids = JSON.stringify(unique);
  const merged = await db.execute(sql`
    update relation_rule_run r
       set scope = jsonb_build_object('product_ids', (
             select jsonb_agg(distinct value) from jsonb_array_elements_text(r.scope->'product_ids' || ${ids}::jsonb)))
     where r.status = 'queued' and r.trigger = 'product_change' and r.rule_id is not null
       and jsonb_array_length(r.scope->'product_ids') <= ${500 - unique.length}
       and r.rule_id in (select id from relation_rule where status = 'active')`);
  const inserted = await db.execute(sql`
    insert into relation_rule_run (id, job_type, rule_id, trigger, scope, status, created_by_type)
    select gen_random_uuid(), 'rule_materialization', rr.id, 'product_change',
           jsonb_build_object('product_ids', ${ids}::jsonb), 'queued', 'system'
      from relation_rule rr
     where rr.status = 'active'
       and not exists (select 1 from relation_rule_run q where q.rule_id = rr.id
                         and q.status = 'queued' and q.trigger = 'product_change'
                         and (q.scope->'product_ids' @> ${ids}::jsonb or q.scope @> '{"full": true}'::jsonb))`);
  return (merged.rowCount ?? 0) + (inserted.rowCount ?? 0);
}

// ---------------------------------------------------------------------------------------------
// Materialization

type Desired = {
  key: string;
  values: Omit<Insert, 'id' | 'environment_id'>;
  /** The key of the paired edge when the rule is bidirectional. */
  pair: string | null;
};

export type RunStats = {
  sources: number;
  targets: number;
  edges_created: number;
  edges_updated: number;
  edges_removed: number;
  suggestions: number;
  skipped_rejected: number;
  skipped_manual: number;
  truncated_sources: number;
};

const keyOf = (edge: {
  source_product_id: string;
  source_variant_id?: string | null;
  target_product_id: string;
  target_variant_id?: string | null;
  relation_type: string;
}) =>
  `${edge.source_product_id}|${edge.source_variant_id ?? ''}|${edge.target_product_id}|${edge.target_variant_id ?? ''}|${edge.relation_type}`;

/** Edges a rule owns: written by it and not edited by hand (BR-F11-12); tombstones excluded. */
const OWNED = sql`origin = 'rule' and status <> 'rejected'`;

/** Deletes the edges a rule owns (pause with `remove_edges`, delete). */
export async function removeRuleEdges(ruleId: string): Promise<RelationRow[]> {
  const removed = await db.execute<RelationRow>(sql`
    delete from product_relation where rule_id = ${ruleId}::uuid and ${OWNED} returning *`);
  return removed.rows;
}

async function edgeEvents(
  context: EventContext,
  runId: string,
  created: RelationRow[],
  updated: RelationRow[],
  removed: RelationRow[],
) {
  const total = created.length + updated.length + removed.length;
  if (total === 0) return;
  const data = (row: RelationRow) => ({
    relation_id: encodePublicId('rel', row.id),
    source_product_id: prd(row.source_product_id),
    target_product_id: prd(row.target_product_id),
    relation_type: row.relation_type,
    origin: row.origin,
    status: row.status,
  });
  if (total > EDGE_EVENT_LIMIT) {
    const products = [
      ...new Set([...created, ...updated, ...removed].map((row) => row.source_product_id)),
    ];
    await emit(context, 'merchandising.relations.bulk_changed', runId, {
      job_run_id: mjr(runId),
      created: created.length,
      updated: updated.length,
      removed: removed.length,
      product_ids: products.slice(0, 1000).map(prd),
    });
    return;
  }
  for (const row of created)
    await emit(context, 'merchandising.relation.created', row.id, data(row));
  for (const row of updated) {
    await emit(context, 'merchandising.relation.updated', row.id, {
      ...data(row),
      changed_fields: ['origin_scores', 'reason_code'],
    });
  }
  for (const row of removed)
    await emit(context, 'merchandising.relation.deleted', row.id, data(row));
}

/** The edges the rule should own for these sources (§8.3.2 loop body). */
async function desiredEdges(
  rule: RuleSpec,
  ruleId: string,
  runId: string,
  sources: Unit[],
  catalogue: Awaited<ReturnType<typeof loadCatalogue>>,
  available: Availability,
  stats: RunStats,
): Promise<Map<string, Desired>> {
  const out = new Map<string, Desired>();
  const pairs: { source: Unit; candidate: Candidate }[] = [];
  for (const source of sources) {
    const { chosen, candidates } = targetsFor(rule, source, catalogue);
    if (candidates > chosen.length) stats.truncated_sources += 1;
    for (const candidate of chosen) pairs.push({ source, candidate });
  }
  const variants = await chooseTargetVariants(rule, pairs, catalogue, available);
  const base = (score: number, params: Record<string, unknown>) => ({
    relation_type: rule.relation_type as Insert['relation_type'],
    origin: 'rule' as const,
    status: rule.output_status,
    score: score.toFixed(6),
    origin_scores: { rule: score },
    reason_code: rule.reason_code as Insert['reason_code'],
    reason_params: params,
    reason_text: rule.name.slice(0, 500),
    rule_id: ruleId,
    job_run_id: runId,
    channel_ids: rule.channel_ids,
  });
  pairs.forEach(({ source, candidate }, index) => {
    const targetVariant = variants[index] ?? null;
    const forward = {
      ...base(candidate.score, candidate.params),
      origin_detail: 'rule' as const,
      source_product_id: source.productId,
      source_variant_id: source.variantId,
      target_product_id: candidate.target.productId,
      target_variant_id: targetVariant,
    };
    const inverse = {
      ...base(candidate.score, candidate.params),
      origin_detail: 'inverse' as const,
      source_product_id: candidate.target.productId,
      source_variant_id: targetVariant,
      target_product_id: source.productId,
      target_variant_id: source.variantId,
    };
    const forwardKey = keyOf(forward);
    const inverseKey = rule.bidirectional ? keyOf(inverse) : null;
    // A forward edge wins over the inverse of another pair (origin_detail `rule`).
    out.set(forwardKey, { key: forwardKey, values: forward, pair: inverseKey });
    if (inverseKey !== null && !out.has(inverseKey)) {
      out.set(inverseKey, { key: inverseKey, values: inverse, pair: forwardKey });
    }
  });
  return out;
}

/** Other source products one changed-product run reaches; the nightly run takes the rest. */
const MAX_AFFECTED_SOURCES = 500;
/** Pairs compared to find them. */
const MAX_AFFECTED_PAIRS = 2_000_000;

/**
 * §8.3.2: the source products the changed products matter to as targets: those the rule links to
 * one of them now, and those one of them matches.
 */
async function affectedSources(
  rule: RuleSpec,
  ruleId: string,
  changed: readonly string[],
  catalogue: Awaited<ReturnType<typeof loadCatalogue>>,
): Promise<string[]> {
  if (nextValueOf(rule) !== undefined) return [];
  const linked = await db.execute<{ id: string }>(sql`
    select distinct source_product_id::text as id from product_relation
     where rule_id = ${ruleId}::uuid and ${OWNED} and origin_detail <> 'inverse'
       and target_product_id = any(${`{${changed.join(',')}}`}::uuid[])
     order by 1 limit ${MAX_AFFECTED_SOURCES}`);
  const out = new Set(linked.rows.map((row) => row.id));
  const ids = new Set(changed);
  const targets = catalogue.targets.filter((target) => ids.has(target.productId));
  if (targets.length * catalogue.sources.length > MAX_AFFECTED_PAIRS) return [...out];
  for (const source of catalogue.sources) {
    if (out.size >= MAX_AFFECTED_SOURCES) break;
    if (ids.has(source.productId) || out.has(source.productId)) continue;
    if (targets.some((target) => scorePair(rule, source, target).pass)) out.add(source.productId);
  }
  return [...out];
}

/**
 * Materializes one rule (§8.3.2) for the whole catalogue or for some source products, inside the
 * caller's scope. Idempotent (BR-F11-12): afterwards the rule owns exactly what it produced; it
 * never touches manual or rejected edges (BR-F11-13). When two rules produce one edge the higher
 * priority owns it and the scores merge (E4).
 */
export async function materializeRule(
  deps: Pick<MerchandisingDependencies, 'catalogue' | 'products' | 'stock' | 'sales'>,
  environmentId: string,
  ruleRow: RuleRow,
  run: RunRow,
  scope: RunScope,
  context: EventContext,
): Promise<RunStats> {
  const rule = specOf(ruleRow);
  const stats: RunStats = {
    sources: 0,
    targets: 0,
    edges_created: 0,
    edges_updated: 0,
    edges_removed: 0,
    suggestions: 0,
    skipped_rejected: 0,
    skipped_manual: 0,
    truncated_sources: 0,
  };
  let scoped = 'product_ids' in scope ? scope.product_ids : null;
  const changes = scoped !== null && run.trigger === 'product_change';
  const catalogue = await loadCatalogue(deps, environmentId, rule, {
    ...(scoped === null || changes ? {} : { sourceIds: scoped }),
  });
  if (scoped !== null && changes) {
    scoped = [
      ...new Set([...scoped, ...(await affectedSources(rule, ruleRow.id, scoped, catalogue))]),
    ];
    const inRun = new Set(scoped);
    catalogue.sources = catalogue.sources.filter((source) => inRun.has(source.productId));
  }
  await checkRunning(run.id);
  stats.sources = catalogue.sources.length;
  stats.targets = catalogue.targets.length;
  const available: Availability = async (ids, channelId) => {
    const described = await deps.stock.describe(ids, channelId, undefined);
    return new Set([...described].filter(([, entry]) => entry.is_available).map(([id]) => id));
  };
  const desired = await desiredEdges(
    rule,
    ruleRow.id,
    run.id,
    catalogue.sources,
    catalogue,
    available,
    stats,
  );

  await checkRunning(run.id);

  // What the rule owns now, in scope: its forward edges of the sources and their inverses.
  const inScope =
    scoped === null
      ? sql`true`
      : sql`((origin_detail <> 'inverse' and source_product_id = any(${`{${scoped.join(',')}}`}::uuid[]))
             or (origin_detail = 'inverse' and target_product_id = any(${`{${scoped.join(',')}}`}::uuid[])))`;
  const owned = await db.execute<RelationRow>(sql`
    select * from product_relation
     where rule_id = ${ruleRow.id}::uuid and ${OWNED} and ${inScope} for update`);
  // BR-F11-15: at most 2 000 000 edges per rule.
  const outside = scoped === null ? 0 : Math.max(0, ruleRow.edge_count - owned.rows.length);
  if (outside + desired.size > MAX_RULE_EDGES) {
    throw new ApiError({
      code: 'PLAN_LIMIT_EXCEEDED',
      details: { limit: MAX_RULE_EDGES, reason: 'rule_edges' },
    });
  }

  // Existing rows of the desired keys (any origin), by key.
  const existing = new Map<string, RelationRow>();
  const sourceIds = [
    ...new Set([...desired.values()].map((edge) => edge.values.source_product_id)),
  ];
  for (let index = 0; index < sourceIds.length; index += 1000) {
    const chunk = sourceIds.slice(index, index + 1000);
    const rows = await db.execute<RelationRow>(sql`
      select * from product_relation
       where relation_type = ${rule.relation_type}
         and source_product_id = any(${`{${chunk.join(',')}}`}::uuid[]) for update`);
    for (const row of rows.rows) existing.set(keyOf(row), row);
  }
  const priorities = new Map(
    (
      await db.execute<{ id: string; priority: number }>(
        sql`select id, priority from relation_rule`,
      )
    ).rows.map((row) => [row.id, row.priority]),
  );

  const created: RelationRow[] = [];
  const updated: RelationRow[] = [];
  const written = new Map<string, RelationRow>();
  const inserts: Insert[] = [];
  for (const edge of desired.values()) {
    const current = existing.get(edge.key);
    const score = edge.values.origin_scores?.['rule'] ?? 1;
    if (current === undefined) {
      inserts.push({
        ...edge.values,
        id: newId(),
        environment_id: environmentId,
        created_by_type: 'system',
        updated_by_type: 'system',
      });
      continue;
    }
    if (current.status === 'rejected') {
      stats.skipped_rejected += 1;
      continue;
    }
    if (current.origin === 'manual') {
      stats.skipped_manual += 1;
      continue;
    }
    const mine = current.origin === 'rule' && current.rule_id === ruleRow.id;
    const otherRule = current.origin === 'rule' && !mine && current.rule_id !== null;
    const takeOver =
      mine ||
      current.origin !== 'rule' ||
      current.rule_id === null ||
      (otherRule && rule.priority > (priorities.get(current.rule_id) ?? 0));
    const scores = {
      ...current.origin_scores,
      rule: Math.max(score, otherRule ? (current.origin_scores['rule'] ?? 0) : 0),
    };
    const changes: Partial<Insert> = takeOver
      ? {
          origin: 'rule',
          origin_detail:
            mine && current.origin_detail === 'rule' ? 'rule' : edge.values.origin_detail,
          origin_scores: scores,
          score: Math.max(Number(current.score), score).toFixed(6),
          // An approved suggestion stays active; `output_status = active` activates suggestions.
          status: current.status === 'active' ? 'active' : rule.output_status,
          reason_code: edge.values.reason_code ?? null,
          reason_params: edge.values.reason_params ?? {},
          reason_text: edge.values.reason_text ?? null,
          rule_id: ruleRow.id,
          channel_ids: edge.values.channel_ids ?? [],
        }
      : { origin_scores: scores };
    const differs = Object.entries(changes).some(
      ([field, value]) =>
        JSON.stringify(value) !== JSON.stringify((current as Record<string, unknown>)[field]),
    );
    if (!differs) {
      if (takeOver) written.set(edge.key, current);
      continue;
    }
    const [row] = await db
      .update(schema.productRelation)
      .set({
        ...changes,
        job_run_id: run.id,
        version: sql`${schema.productRelation.version} + 1`,
        updated_by_type: 'system',
        updated_by_id: null,
      })
      .where(sql`id = ${current.id}`)
      .returning();
    if (!row) continue;
    updated.push(row);
    if (takeOver) written.set(edge.key, row);
  }
  await assertEdgeRoom(environmentId, inserts.length);
  for (let index = 0; index < inserts.length; index += 500) {
    await checkRunning(run.id);
    const rows = await db
      .insert(schema.productRelation)
      .values(inserts.slice(index, index + 500))
      .returning();
    for (const row of rows) {
      created.push(row);
      written.set(keyOf(row), row);
      if (row.status === 'suggested') stats.suggestions += 1;
    }
  }

  // Edges the rule no longer produces (BR-F11-12); hand-edited ones are manual and not owned.
  const removedIds = owned.rows.filter((row) => !desired.has(keyOf(row))).map((row) => row.id);
  const removed: RelationRow[] = [];
  for (let index = 0; index < removedIds.length; index += 1000) {
    const chunk = removedIds.slice(index, index + 1000);
    const rows = await db.execute<RelationRow>(sql`
      delete from product_relation where id = any(${`{${chunk.join(',')}}`}::uuid[]) returning *`);
    removed.push(...rows.rows);
  }

  // Inverse links of bidirectional pairs the rule wrote.
  for (const edge of desired.values()) {
    if (edge.pair === null) continue;
    const mine = written.get(edge.key);
    const other = written.get(edge.pair);
    if (mine && other && mine.inverse_relation_id !== other.id) {
      await db
        .update(schema.productRelation)
        .set({ inverse_relation_id: other.id })
        .where(sql`id = ${mine.id}`);
    }
  }

  stats.edges_created = created.length;
  stats.edges_updated = updated.length;
  stats.edges_removed = removed.length;
  await edgeEvents(context, run.id, created, updated, removed);
  return stats;
}

// ---------------------------------------------------------------------------------------------
// The job

type Environment = { id: string; organization_id: string };

/** Claims the oldest queued run of the environment in scope (skips rows another worker holds). */
async function claim(): Promise<RunRow | undefined> {
  const claimed = await db.execute<{ id: string }>(sql`
    update relation_rule_run set status = 'running', started_at = now()
     where id = (select id from relation_rule_run
                  where status = 'queued' and job_type = 'rule_materialization'
                  order by created_at, id limit 1 for update skip locked)
     returning id`);
  const id = claimed.rows[0]?.id;
  if (id === undefined) return undefined;
  const [row] = await db
    .select()
    .from(schema.relationRuleRun)
    .where(sql`id = ${id}`);
  return row;
}

/** Queues the nightly full run of every active rule without a full run in the last 24 hours. */
async function queueNightly(now: Date): Promise<void> {
  const since = new Date(now.getTime() - NIGHTLY_MS);
  const due = await db.execute<{ id: string }>(sql`
    select r.id from relation_rule r
     where r.status = 'active'
       and not exists (select 1 from relation_rule_run q
                        where q.rule_id = r.id and q.scope @> '{"full": true}'::jsonb
                          and q.status in ('queued', 'running', 'completed')
                          and q.created_at > ${since.toISOString()}::timestamptz)
     order by r.priority desc, r.id`);
  const context = systemContext();
  for (const rule of due.rows) await queueRun(context, rule, 'schedule', { full: true });
}

/** Runs one claimed run: materializes, records stats and the rule's cache columns. */
export async function executeRun(
  deps: Pick<MerchandisingDependencies, 'catalogue' | 'products' | 'stock' | 'sales'>,
  environment: Environment,
  run: RunRow,
): Promise<RunRow> {
  const scope = {
    kind: 'environment' as const,
    organizationId: environment.organization_id,
    environmentId: environment.id,
  };
  const context = systemContext();
  try {
    return await runInScope(scope, async () => {
      const [rule] = await db
        .select()
        .from(schema.relationRule)
        .where(sql`id = ${run.rule_id}::uuid`)
        .for('update');
      const current = await db
        .select()
        .from(schema.relationRuleRun)
        .where(sql`id = ${run.id}`)
        .then((rows) => rows[0]);
      // Cancelled while queued (merchandising_job.cancel, pause, delete).
      if (current?.status !== 'running') return current ?? run;
      if (!rule || rule.status !== 'active') {
        const [cancelled] = await db
          .update(schema.relationRuleRun)
          .set({ status: 'cancelled', completed_at: new Date(), error: 'rule_not_active' })
          .where(sql`id = ${run.id}`)
          .returning();
        return cancelled ?? run;
      }
      const scoped = run.scope as { full?: boolean; product_ids?: string[] };
      const runScope: RunScope =
        scoped.product_ids !== undefined && scoped.full !== true
          ? { product_ids: scoped.product_ids }
          : { full: true };
      const stats = await materializeRule(deps, environment.id, rule, run, runScope, context);
      const counted = await db.execute<{ n: string }>(sql`
        select count(*)::text as n from product_relation where rule_id = ${rule.id}::uuid and ${OWNED}`);
      await db
        .update(schema.relationRule)
        .set({
          edge_count: Number(counted.rows[0]?.n ?? 0),
          last_run_id: run.id,
          last_materialized_at: new Date(),
        })
        .where(sql`id = ${rule.id}`);
      const [done] = await db
        .update(schema.relationRuleRun)
        .set({ status: 'completed', progress: '100', stats, completed_at: new Date() })
        .where(sql`id = ${run.id} and status = 'running'`)
        .returning();
      if (!done) throw new RunCancelled();
      await emit(context, 'merchandising.job.completed', done.id, jobEventData(done));
      return done;
    });
  } catch (error) {
    if (error instanceof RunCancelled) {
      return runInScope(scope, async () => {
        const [cancelled] = await db
          .select()
          .from(schema.relationRuleRun)
          .where(sql`id = ${run.id}`);
        return cancelled ?? run;
      });
    }
    const code = error instanceof ApiError ? (error.items[0]?.code ?? 'INTERNAL') : 'INTERNAL';
    return runInScope(scope, async () => {
      const [failed] = await db
        .update(schema.relationRuleRun)
        .set({ status: 'failed', error: code, completed_at: new Date() })
        .where(sql`id = ${run.id}`)
        .returning();
      if (failed) {
        await db
          .update(schema.relationRule)
          .set({ last_run_id: failed.id })
          .where(sql`id = ${failed.rule_id}::uuid`);
        await emit(context, 'merchandising.job.failed', failed.id, {
          ...jobEventData(failed),
          error: code,
        });
      }
      return failed ?? run;
    });
  }
}

/** Queues due nightly runs and works through queued runs of one environment. */
export async function drainEnvironment(
  deps: Pick<MerchandisingDependencies, 'catalogue' | 'products' | 'stock' | 'sales'>,
  environment: Environment,
  now: Date = new Date(),
  limit = RUNS_PER_TICK,
): Promise<RunRow[]> {
  const scope = {
    kind: 'environment' as const,
    organizationId: environment.organization_id,
    environmentId: environment.id,
  };
  await runInScope(scope, () => queueNightly(now));
  const done: RunRow[] = [];
  while (done.length < limit) {
    const run = await runInScope(scope, claim);
    if (!run) break;
    done.push(await executeRun(deps, environment, run));
  }
  return done;
}

/** The `merchandising.rules` job: every environment with active rules or queued runs. */
export async function merchandisingRulesTick(
  deps: Pick<MerchandisingDependencies, 'catalogue' | 'products' | 'stock' | 'sales'>,
  now: Date = new Date(),
): Promise<number> {
  const environments = await runCrossEnv('merchandising_rules_scan', async () => {
    const found = await db.execute<Environment>(sql`
      select e.id, e.organization_id from environment e
       where exists (select 1 from relation_rule r where r.environment_id = e.id and r.status = 'active')
          or exists (select 1 from relation_rule_run q where q.environment_id = e.id and q.status = 'queued')`);
    return found.rows;
  });
  let runs = 0;
  for (const environment of environments) {
    runs += (await drainEnvironment(deps, environment, now)).length;
  }
  return runs;
}
