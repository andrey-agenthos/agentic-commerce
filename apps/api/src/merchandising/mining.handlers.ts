import {
  ApiError,
  decodePublicId,
  encodePublicId,
  type copurchaseRun,
  type copurchaseStats,
  type CopurchaseStat,
  type relationEvidence,
} from '@commerce/contracts';
import { db, newId, schema, sql } from '@commerce/db';
import { emit, environmentOf, notFound, writeAudit } from '../attributes/support.js';
import type { OperationHandler } from '../gateway/handlers.js';
import { loadMiningSettings } from './mining.js';
import type { MerchandisingDependencies } from './ports.js';
import { jobEventData, presentRun } from './rule-runs.js';

// F11 §9.1.2 mining operations (slice F11.6): queue a co-purchase run, read its statistics and the
// evidence of a pair. The run itself is the `merchandising.copurchase` job; runs are listed by
// F11.4's `merchandising_job.*` operations.

type RunRow = schema.RelationRuleRunRow;
type StatRow = schema.CopurchaseStatRow;

const mjr = (id: string) => encodePublicId('mjr', id);
function presentStat(row: StatRow): CopurchaseStat {
  const ref = row.level === 'category' ? 'cat' : 'prd';
  return {
    signal: row.signal,
    level: row.level,
    antecedent_id: encodePublicId(ref, row.antecedent_id),
    consequent_id: encodePublicId(ref, row.consequent_id),
    window_days: row.window_days,
    pair_count: row.pair_count,
    pair_count_raw: row.pair_count_raw,
    antecedent_count: row.antecedent_count,
    consequent_count: row.consequent_count,
    total_count: row.total_count,
    support: row.support,
    confidence: row.confidence,
    lift: row.lift,
    score: row.score,
    seasonal_factor: row.seasonal_factor,
    substitution_index: row.substitution_index,
    classification: row.classification,
    computed_at: new Date(row.computed_at).toISOString(),
  };
}

export function miningHandlers(deps: MerchandisingDependencies) {
  async function productOf(environmentId: string, ref: string, field: string): Promise<string> {
    const id = decodePublicId('prd', ref);
    if (id === undefined) throw notFound(field);
    const found = await deps.products.find(environmentId, [id], { includeDeleted: true });
    if (!found.has(id)) throw notFound(field);
    return id;
  }

  async function longWindow(signal: schema.CopurchaseSignal): Promise<number> {
    const settings = await loadMiningSettings();
    return signal === 'co_purchase' ? settings.copurchase.window_days : settings.coview.window_days;
  }

  async function pairStat(
    signal: schema.CopurchaseSignal,
    source: string,
    target: string,
  ): Promise<StatRow | undefined> {
    const window = await longWindow(signal);
    const [row] = await db
      .select()
      .from(schema.copurchaseStat)
      .where(
        sql`signal = ${signal} and level = 'product' and antecedent_id = ${source}
          and consequent_id = ${target} and window_days = ${window} and channel_id is null`,
      )
      .limit(1);
    return row;
  }

  return {
    run: (async (input, context) => {
      const environment = environmentOf(context);
      const inserted = await db.execute<RunRow>(sql`
        insert into relation_rule_run (id, job_type, trigger, scope, status, created_by_type, created_by_id)
        values (${newId()}, 'copurchase_mining',
                ${context.principal.dashboardSession === true ? 'manual' : 'api'},
                ${JSON.stringify({ full: input.full ?? true })}::jsonb, 'queued',
                ${context.principal.actor.type}, ${context.principal.actor.id}::uuid)
        on conflict do nothing
        returning *`);
      const row = inserted.rows[0];
      if (!row) {
        const [active] = await db
          .select({ id: schema.relationRuleRun.id })
          .from(schema.relationRuleRun)
          .where(sql`job_type = 'copurchase_mining' and status in ('queued', 'running')`)
          .limit(1);
        throw new ApiError({
          code: 'CONFLICT',
          details: active ? { job_run_id: mjr(active.id) } : {},
        });
      }
      await writeAudit(deps.audit, context, {
        operation: 'copurchase.run',
        action: 'create',
        resource: { type: 'relation_rule_run', id: row.id },
        after: row,
        context: { environment_id: environment.id },
      });
      await emit(context, 'merchandising.job.started', row.id, jobEventData(row));
      return presentRun(row);
    }) satisfies OperationHandler<typeof copurchaseRun>,

    stats: (async (input, context) => {
      const environment = environmentOf(context);
      const product = await productOf(environment.id, input.product_id, 'product_id');
      const signal = input.signal ?? 'co_purchase';
      const window = input.window_days ?? (await longWindow(signal));
      const rows = await db
        .select()
        .from(schema.copurchaseStat)
        .where(
          sql`signal = ${signal} and level = 'product' and antecedent_id = ${product}
            and window_days = ${window} and channel_id is null`,
        )
        .orderBy(sql`score desc, consequent_id asc`)
        .limit(input.limit ?? 20);
      return { items: rows.map(presentStat) };
    }) satisfies OperationHandler<typeof copurchaseStats>,

    evidence: (async (input, context) => {
      const environment = environmentOf(context);
      const source = await productOf(environment.id, input.source_product_id, 'source_product_id');
      const target = await productOf(environment.id, input.target_product_id, 'target_product_id');
      const copurchase = await pairStat('co_purchase', source, target);
      const coview = await pairStat('co_view', source, target);
      const cocart = await pairStat('co_cart', source, target);
      const viewThenBuy = await pairStat('view_then_buy', source, target);
      const rules = await db.execute<{ rule_id: string }>(sql`
        select distinct rule_id from product_relation
        where environment_id = ${environment.id} and source_product_id = ${source}
          and target_product_id = ${target} and rule_id is not null
        order by rule_id`);
      return {
        copurchase: copurchase ? presentStat(copurchase) : null,
        coview: coview ? presentStat(coview) : null,
        cocart: cocart ? presentStat(cocart) : null,
        view_then_buy: viewThenBuy ? presentStat(viewThenBuy) : null,
        classification: copurchase?.classification ?? coview?.classification ?? null,
        rules_matching: rules.rows.map((row) => encodePublicId('rlr', row.rule_id)),
        // Embeddings (F11.10) and the LLM judge (F11.11) add theirs.
        embedding_cosine: null,
        llm: null,
      };
    }) satisfies OperationHandler<typeof relationEvidence>,
  };
}
