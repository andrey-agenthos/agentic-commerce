import { COMPLEMENT_RELATION_TYPES, encodePublicId, newRequestId } from '@commerce/contracts';
import { db, newId, runCrossEnv, runInScope, schema, sql, type Scope } from '@commerce/db';
import { emitEvent } from '@commerce/events';
import {
  blendScore,
  buildBaskets,
  classify,
  conditional,
  COPURCHASE_DEFAULTS,
  countPairs,
  COVIEW_DEFAULTS,
  decayWeight,
  MAX_STORED_CONSEQUENTS,
  ORIGIN_WEIGHT_DEFAULTS,
  pairScore,
  pairStats,
  repurchaseIntervals,
  seasonalFactor,
  substitutionIndex,
  topPerAntecedent,
  viewThenBuyStats,
  withDefaults,
  type BrowsingSession,
  type Classification,
  type ClassifyInput,
  type CopurchaseSettings,
  type CoviewSettings,
  type PairCounts,
  type PairStat,
  type StoredOrder,
} from './copurchase.js';
import type { MerchandisingDependencies } from './ports.js';
import { assertEdgeRoom, checkRunning, RunCancelled } from './run-control.js';
import { bucketOf, heldBuckets } from './review-feedback.js';
import { jobEventData } from './rule-runs.js';
import { feedbackOf } from './settings.handlers.js';

// F11.6 co-purchase and co-view mining (§8.4–8.5, job `copurchase_mining` of §8.13): one run
// recomputes the window from the order baskets the worker stored (`copurchase_order`, from F18
// events) and the F19 browsing sessions (port), replaces `copurchase_stat`, and materializes the
// `algorithm` edges of `product_relation` (BR-F11-01/07, §8.4.3). Runs are `relation_rule_run`
// rows (F11.4's job log) of job type `copurchase_mining`; the job events are F11.4's.

export const COPURCHASE_JOB = 'merchandising.copurchase';

type RunRow = schema.RelationRuleRunRow;
type RelationRow = schema.ProductRelationRow;
type Insert = typeof schema.productRelation.$inferInsert;
type StatInsert = typeof schema.copurchaseStat.$inferInsert;
type Kinds = Map<string, { category_id: string | null; product_type_id: string | null }>;

const SYSTEM = { type: 'system', id: null } as const;
const COMPLEMENT = new Set<string>(COMPLEMENT_RELATION_TYPES);
/** Per-edge events up to this many changes, then one `merchandising.relations.bulk_changed`. */
const PER_EDGE_EVENT_LIMIT = 100;
const MAX_EVENT_PRODUCT_IDS = 1000;
const ORDER_BATCH = 5000;
const INSERT_BATCH = 500;
const PERIOD_MS = { daily: 86_400_000, weekly: 7 * 86_400_000 } as const;
/** A scheduled run is due a little early so the daily clock does not drift by the tick interval. */
const SCHEDULE_SLACK_MS = 30 * 60_000;
/** §8.13 target ≤ 30 min for 1 M orders; a run still `running` after this died with its process. */
const STALE_RUN_MS = 2 * 3_600_000;

const mjr = (id: string) => encodePublicId('mjr', id);
const prd = (id: string) => encodePublicId('prd', id);
const fixed = (value: number, digits: number) => value.toFixed(digits);
const pairOf = (a: string, b: string) => `${a}>${b}`;

export type MiningSettings = {
  copurchase: CopurchaseSettings;
  coview: CoviewSettings;
  originWeights: Record<string, number>;
  feedback: { adaptive_thresholds: boolean; min_decisions: number };
};

export async function loadMiningSettings(): Promise<MiningSettings> {
  const [row] = await db
    .select({
      copurchase: schema.merchandisingSettings.copurchase,
      coview: schema.merchandisingSettings.coview,
      origin_weights: schema.merchandisingSettings.origin_weights,
      feedback: schema.merchandisingSettings.feedback,
    })
    .from(schema.merchandisingSettings)
    .limit(1);
  return {
    copurchase: withDefaults(COPURCHASE_DEFAULTS, row?.copurchase),
    coview: withDefaults(COVIEW_DEFAULTS, row?.coview),
    originWeights: { ...ORIGIN_WEIGHT_DEFAULTS, ...(row?.origin_weights ?? {}) },
    feedback: feedbackOf(row?.feedback),
  };
}

/** F11.4's job events; `merchandising.job.started` is sent when a run is queued (as F11.4 does). */
export async function emitJob(
  type: 'merchandising.job.started' | 'merchandising.job.completed' | 'merchandising.job.failed',
  run: RunRow,
): Promise<void> {
  await emitEvent({
    type,
    subject: { id: run.id },
    data:
      type === 'merchandising.job.failed'
        ? { ...jobEventData(run), error: run.error ?? 'internal' }
        : jobEventData(run),
    actor: SYSTEM,
    correlationId: newRequestId(),
  });
}

/**
 * The queued run of the environment, or a new scheduled one (queued and announced) when the last
 * finished run is older than `copurchase.schedule`; then marked running. Null when nothing is due
 * or one is running.
 */
async function claim(now: Date): Promise<RunRow | null> {
  const queued = await db.execute<RunRow>(sql`
    select * from relation_rule_run
     where job_type = 'copurchase_mining' and status in ('queued', 'running')
     order by created_at limit 1 for update skip locked`);
  let run = queued.rows[0];
  if (run?.status === 'running') {
    // A run whose process died stays `running`; after STALE_RUN_MS it is failed so mining resumes.
    const started = run.started_at ? new Date(run.started_at).getTime() : 0;
    if (now.getTime() - started < STALE_RUN_MS) return null;
    await fail(run);
    return null;
  }
  if (!run) {
    const { copurchase } = await loadMiningSettings();
    if (copurchase.schedule === 'manual') return null;
    const last = await db.execute<{ at: Date | string | null }>(sql`
      select max(coalesce(completed_at, created_at)) as at from relation_rule_run
       where job_type = 'copurchase_mining' and status in ('completed', 'failed')`);
    const at = last.rows[0]?.at;
    if (
      at &&
      now.getTime() - new Date(at).getTime() < PERIOD_MS[copurchase.schedule] - SCHEDULE_SLACK_MS
    ) {
      return null;
    }
    const inserted = await db.execute<RunRow>(sql`
      insert into relation_rule_run (id, job_type, trigger, scope, status, created_by_type)
      values (${newId()}, 'copurchase_mining', 'schedule', '{"full": true}'::jsonb, 'queued', 'system')
      on conflict do nothing
      returning *`);
    run = inserted.rows[0];
    if (!run) return null;
    await emitJob('merchandising.job.started', run);
  }
  const [started] = await db
    .update(schema.relationRuleRun)
    .set({ status: 'running', started_at: now, progress: '0' })
    .where(sql`id = ${run.id}`)
    .returning();
  return started ?? null;
}

/** Orders of the window, read in keyset batches; older rows past every window are purged. */
async function loadOrders(since: Date, purgeBefore: Date): Promise<StoredOrder[]> {
  await db.execute(sql`delete from copurchase_order where placed_at < ${purgeBefore}`);
  const out: StoredOrder[] = [];
  let after: { at: Date; id: string } | null = null;
  for (;;) {
    const cursor: { at: Date; id: string } | null = after;
    const batch: { rows: StoredOrder[] } = await db.execute<StoredOrder>(sql`
      select order_id, customer_key, placed_at, lines, corrections from copurchase_order
       where is_void = false and placed_at >= ${since}
         ${cursor ? sql`and (placed_at, order_id) > (${cursor.at}, ${cursor.id}::uuid)` : sql``}
       order by placed_at, order_id limit ${ORDER_BATCH}`);
    out.push(...batch.rows);
    const last: StoredOrder | undefined = batch.rows.at(-1);
    if (!last || batch.rows.length < ORDER_BATCH) break;
    after = { at: new Date(last.placed_at), id: last.order_id };
  }
  return out;
}

async function loadKinds(
  deps: MerchandisingDependencies,
  environmentId: string,
  ids: readonly string[],
): Promise<Kinds> {
  const out: Kinds = new Map();
  for (let i = 0; i < ids.length; i += 1000) {
    const part = await deps.products.kinds(environmentId, ids.slice(i, i + 1000));
    for (const [id, kind] of part) out.set(id, kind);
  }
  return out;
}

const indexStats = (stats: readonly PairStat[]) =>
  new Map(stats.map((row) => [pairOf(row.antecedent, row.consequent), row]));

type Candidate = {
  source: string;
  target: string;
  type: 'frequently_bought_together' | 'cross_sell' | 'alternative';
  detail: 'copurchase' | 'coview';
  score: number;
  confidence: number;
  status: 'active' | 'suggested';
  reasonCode: 'frequently_bought_together' | 'customers_also_viewed';
  reasonParams: Record<string, unknown>;
};

export type MiningStats = {
  orders: number;
  baskets: number;
  sessions: number;
  pairs: number;
  stats_rows: number;
  edges_created: number;
  edges_updated: number;
  edges_removed: number;
  evidence_updated: number;
  suggestions: number;
  skipped_rejected: number;
};

/** §8.4–8.5 statistics and edge candidates of one environment (no writes). */
export async function computeMining(
  deps: MerchandisingDependencies,
  environmentId: string,
  settings: MiningSettings,
  now: Date,
): Promise<{
  statRows: StatInsert[];
  candidates: Candidate[];
  repurchase: ReturnType<typeof repurchaseIntervals>;
  counts: Pick<MiningStats, 'orders' | 'baskets' | 'sessions' | 'pairs'>;
}> {
  const cp = settings.copurchase;
  const cv = settings.coview;
  const longSince = new Date(now.getTime() - cp.window_days * 86_400_000);
  const recentSince = new Date(now.getTime() - cp.recent_window_days * 86_400_000);
  const purgeBefore = new Date(
    longSince.getTime() - Math.max(0, cp.merge_customer_orders_hours) * 3_600_000,
  );
  const orders = await loadOrders(longSince, purgeBefore);
  const baskets = buildBaskets(orders, cp).filter((basket) => basket.at >= longSince);
  const weighted = baskets.map((basket) => ({
    items: basket.items,
    weight: decayWeight(basket.at, now, cp.half_life_days),
    at: basket.at,
  }));
  const products = [...new Set(baskets.flatMap((basket) => basket.items))];

  const sessions: BrowsingSession[] = cv.enabled
    ? await deps.sessions.since(
        environmentId,
        new Date(now.getTime() - cv.window_days * 86_400_000),
      )
    : [];
  const sessionProducts = sessions.flatMap((session) => [
    ...session.viewed,
    ...session.carted,
    ...session.purchased_after,
  ]);
  const kinds = await loadKinds(deps, environmentId, [
    ...new Set([...products, ...sessionProducts]),
  ]);

  // §8.4.2 co-purchase: the long window (with seasonality from the recent one) and categories.
  const longCounts = countPairs(weighted);
  const longStats = pairStats(longCounts, cp.min_pair_orders);
  const recentStats = indexStats(
    pairStats(countPairs(weighted.filter((set) => set.at >= recentSince)), cp.min_pair_orders),
  );
  const categoryCounts = countPairs(
    weighted.map((set) => ({
      weight: set.weight,
      items: [
        ...new Set(
          set.items
            .map((item) => kinds.get(item)?.category_id ?? null)
            .filter((id): id is string => id !== null),
        ),
      ],
    })),
  );
  const categoryStats = pairStats(categoryCounts, cp.min_pair_orders);

  // §8.5.1 sessions as baskets, no decay.
  const viewCounts: PairCounts = countPairs(
    sessions.map((session) => ({
      items: [...new Set(session.viewed)].slice(0, cv.max_views_per_session),
      weight: 1,
    })),
  );
  const viewStats = indexStats(pairStats(viewCounts, cv.min_pair_sessions));
  const cartStats = pairStats(
    countPairs(sessions.map((session) => ({ items: session.carted, weight: 1 }))),
    cv.min_pair_sessions,
  );
  const vtb = viewThenBuyStats(sessions, cv.min_pair_sessions);
  const vtbStats = indexStats(vtb.stats);
  const longIndex = indexStats(longStats);

  const sameKind = (a: string, b: string) => {
    const ka = kinds.get(a);
    const kb = kinds.get(b);
    if (!ka || !kb) return false;
    return (
      (ka.category_id !== null && ka.category_id === kb.category_id) ||
      (ka.product_type_id !== null && ka.product_type_id === kb.product_type_id)
    );
  };
  const classification = new Map<string, { value: Classification; si: number }>();
  const inputOf = (a: string, b: string): ClassifyInput => {
    const bought = longIndex.get(pairOf(a, b));
    return {
      copurchaseKept: bought !== undefined && bought.confidence >= cp.min_confidence,
      copurchaseLift: bought?.lift ?? 0,
      copurchaseConfidence: conditional(longCounts, a, b),
      coviewConfidence: viewStats.get(pairOf(a, b))?.confidence ?? 0,
      viewThenBuyConfidence: vtbStats.get(pairOf(a, b))?.confidence ?? 0,
      sameKind: sameKind(a, b),
      minLift: cp.min_lift,
    };
  };
  for (const key of new Set([...longIndex.keys(), ...viewStats.keys(), ...vtbStats.keys()])) {
    const [a, b] = key.split('>') as [string, string];
    const input = inputOf(a, b);
    classification.set(key, { value: classify(input), si: substitutionIndex(input) });
  }

  const longScore = (row: PairStat) => {
    const season = seasonalFactor(
      recentStats.get(pairOf(row.antecedent, row.consequent))?.lift,
      row.lift,
    );
    const base = pairScore(row.confidence, row.lift, row.raw);
    return { season, score: Math.min(1, base * (season ?? 1)) };
  };

  const computedAt = now;
  const statRows: StatInsert[] = [];
  const toRow = (
    signal: schema.CopurchaseSignal,
    level: schema.CopurchaseLevel,
    windowDays: number,
    row: PairStat,
    score: number,
    extra: Partial<StatInsert> = {},
  ): StatInsert => ({
    environment_id: environmentId,
    signal,
    level,
    antecedent_id: row.antecedent,
    consequent_id: row.consequent,
    window_days: windowDays,
    channel_id: null,
    pair_count: fixed(row.pairCount, 4),
    pair_count_raw: row.raw,
    antecedent_count: fixed(row.antecedentCount, 4),
    consequent_count: fixed(row.consequentCount, 4),
    total_count: fixed(row.total, 4),
    support: fixed(row.support, 8),
    confidence: fixed(row.confidence, 6),
    lift: fixed(row.lift, 4),
    score: fixed(score, 6),
    computed_at: computedAt,
    ...extra,
  });
  const keep = (rows: readonly PairStat[], score: (row: PairStat) => number) =>
    topPerAntecedent(rows, score, MAX_STORED_CONSEQUENTS);
  const classified = (row: PairStat) => {
    const found = classification.get(pairOf(row.antecedent, row.consequent));
    return found
      ? { classification: found.value, substitution_index: fixed(Math.min(found.si, 999_999), 4) }
      : {};
  };
  for (const row of keep(longStats, (r) => longScore(r).score)) {
    const { season, score } = longScore(row);
    statRows.push(
      toRow('co_purchase', 'product', cp.window_days, row, score, {
        seasonal_factor: season === null ? null : fixed(season, 4),
        ...classified(row),
      }),
    );
  }
  if (cp.recent_window_days !== cp.window_days) {
    const recent = [...recentStats.values()];
    const score = (r: PairStat) => pairScore(r.confidence, r.lift, r.raw);
    for (const row of keep(recent, score)) {
      statRows.push(toRow('co_purchase', 'product', cp.recent_window_days, row, score(row)));
    }
  }
  const plain = (r: PairStat) => pairScore(r.confidence, r.lift, r.raw);
  for (const row of keep(categoryStats, plain)) {
    statRows.push(toRow('co_purchase', 'category', cp.window_days, row, plain(row)));
  }
  for (const row of keep([...viewStats.values()], plain)) {
    statRows.push(toRow('co_view', 'product', cv.window_days, row, plain(row), classified(row)));
  }
  for (const row of keep(cartStats, plain)) {
    statRows.push(toRow('co_cart', 'product', cv.window_days, row, plain(row)));
  }
  for (const row of keep(vtb.stats, plain)) {
    statRows.push(toRow('view_then_buy', 'product', cv.window_days, row, plain(row)));
  }

  // §8.4.3 / §8.5.2 edge candidates; both products must exist (deleted ones are not in `kinds`).
  const candidates: Candidate[] = [];
  for (const row of longStats) {
    const { antecedent: a, consequent: b } = row;
    if (!kinds.has(a) || !kinds.has(b)) continue;
    if (row.confidence < cp.min_confidence || row.lift < cp.min_lift) continue;
    const value = classification.get(pairOf(a, b))?.value;
    if (value !== 'complement' && value !== 'ambiguous') continue;
    // §8.5.2: an ambiguous pair (same kind) is a cross_sell candidate for review only.
    const complement = value === 'complement';
    candidates.push({
      source: a,
      target: b,
      type: complement ? 'frequently_bought_together' : 'cross_sell',
      detail: 'copurchase',
      score: longScore(row).score,
      confidence: row.confidence,
      status: complement ? cp.auto_status : 'suggested',
      reasonCode: 'frequently_bought_together',
      reasonParams: complement
        ? { orders: row.raw }
        : { orders: row.raw, classification: 'ambiguous' },
    });
  }
  for (const [key, found] of classification) {
    if (found.value !== 'substitute') continue;
    const [a, b] = key.split('>') as [string, string];
    if (!kinds.has(a) || !kinds.has(b)) continue;
    const evidence = viewStats.get(key) ?? vtbStats.get(key);
    if (!evidence) continue;
    candidates.push({
      source: a,
      target: b,
      type: 'alternative',
      detail: 'coview',
      score: plain(evidence),
      confidence: evidence.confidence,
      status: cv.auto_status,
      reasonCode: 'customers_also_viewed',
      reasonParams: { sessions: evidence.raw },
    });
  }
  // §8.7.1: where people reject most edges, new ones wait for review.
  const held = await heldBuckets(deps, environmentId, settings.feedback);
  for (const candidate of candidates) {
    const bucket = bucketOf(
      candidate.detail,
      candidate.type,
      kinds.get(candidate.source)?.category_id ?? null,
      kinds.get(candidate.target)?.category_id ?? null,
    );
    if (held.has(bucket)) candidate.status = 'suggested';
  }
  const top: Candidate[] = [];
  for (const type of ['frequently_bought_together', 'cross_sell', 'alternative'] as const) {
    top.push(
      ...topPerAntecedent(
        candidates
          .filter((candidate) => candidate.type === type)
          .map((candidate) => ({
            ...candidate,
            antecedent: candidate.source,
            consequent: candidate.target,
          })),
        (candidate) => candidate.score,
        cp.top_k,
      ),
    );
  }
  return {
    statRows,
    candidates: top,
    repurchase: repurchaseIntervals(orders),
    counts: {
      orders: orders.length,
      baskets: baskets.length,
      sessions: sessions.length,
      pairs: longCounts.pairs.size,
    },
  };
}

async function replaceStats(rows: readonly StatInsert[]): Promise<void> {
  await db.execute(sql`delete from copurchase_stat`);
  for (let i = 0; i < rows.length; i += INSERT_BATCH) {
    await db.insert(schema.copurchaseStat).values(rows.slice(i, i + INSERT_BATCH));
  }
}

async function replaceRepurchase(
  rows: ReturnType<typeof repurchaseIntervals>,
  now: Date,
): Promise<void> {
  await db.execute(sql`delete from product_repurchase`);
  for (let i = 0; i < rows.length; i += INSERT_BATCH) {
    await db.insert(schema.productRepurchase).values(
      rows.slice(i, i + INSERT_BATCH).map((row) => ({
        product_id: row.productId,
        median_days: row.medianDays,
        intervals: row.intervals,
        computed_at: now,
      })),
    );
  }
}

const uuidArray = (ids: readonly string[]) => `{${ids.join(',')}}`;

type EdgeChange =
  | { kind: 'created'; row: RelationRow }
  | { kind: 'updated'; row: RelationRow; fields: string[] }
  | { kind: 'removed'; row: RelationRow };

const edgeEventData = (row: RelationRow) => ({
  relation_id: encodePublicId('rel', row.id),
  source_product_id: prd(row.source_product_id),
  target_product_id: prd(row.target_product_id),
  relation_type: row.relation_type,
  origin: row.origin,
  status: row.status,
});

const sameScores = (a: Record<string, number>, b: Record<string, number>) =>
  JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());

/**
 * §8.4.3 edge materialization: new `algorithm` edges, refreshed ones, evidence on manual and rule
 * complement edges (no FBT row next to them), rejected tombstones left alone (BR-F11-07) and the
 * mined edges no longer produced removed (§7.1 auto-cleanup).
 */
async function materialize(
  run: RunRow,
  candidates: readonly Candidate[],
  weights: Record<string, number>,
): Promise<{ changes: EdgeChange[]; evidence: number; skippedRejected: number }> {
  const sources = candidates.map((candidate) => candidate.source);
  const targets = candidates.map((candidate) => candidate.target);
  const existing = await db.execute<RelationRow>(sql`
    select * from product_relation
     where (origin = 'algorithm' and origin_detail in ('copurchase', 'coview'))
        or (source_product_id, target_product_id) in (
             select * from unnest(${uuidArray(sources)}::uuid[], ${uuidArray(targets)}::uuid[]))
     for update`);
  const rows = existing.rows;
  const byPair = new Map<string, RelationRow[]>();
  for (const row of rows) {
    const key = pairOf(row.source_product_id, row.target_product_id);
    const list = byPair.get(key) ?? [];
    list.push(row);
    byPair.set(key, list);
  }
  const produced = new Set<string>();
  const changes: EdgeChange[] = [];
  let evidence = 0;
  let skippedRejected = 0;

  const addEvidence = async (row: RelationRow, origin: string, score: number) => {
    const scores = { ...row.origin_scores, [origin]: Number(score.toFixed(6)) };
    if (sameScores(scores, row.origin_scores)) return;
    await db
      .update(schema.productRelation)
      .set({ origin_scores: scores, updated_by_type: 'system', updated_by_id: null })
      .where(sql`id = ${row.id}`);
    evidence += 1;
  };

  for (const candidate of candidates) {
    const pair = byPair.get(pairOf(candidate.source, candidate.target)) ?? [];
    const score = Number(candidate.score.toFixed(6));
    const same = pair.find(
      (row) =>
        row.relation_type === candidate.type &&
        row.source_variant_id === null &&
        row.target_variant_id === null,
    );
    if (same) produced.add(same.id);
    if (same?.status === 'rejected') {
      skippedRejected += 1;
      continue;
    }
    // §8.4.3: a manual or rule complement edge takes the co-purchase score as evidence only.
    if (candidate.detail === 'copurchase') {
      const curated = pair.filter(
        (row) =>
          COMPLEMENT.has(row.relation_type) &&
          (row.origin === 'manual' || row.origin === 'rule') &&
          row.status !== 'rejected',
      );
      if (curated.length > 0) {
        for (const row of curated) await addEvidence(row, 'copurchase', score);
        continue;
      }
    }
    // BR-F11-01: an edge of a higher-precedence origin is never downgraded.
    if (same && same.origin !== 'algorithm') {
      await addEvidence(same, candidate.detail, score);
      continue;
    }
    const originScores = { ...(same?.origin_scores ?? {}), [candidate.detail]: score };
    const values = {
      score: fixed(blendScore(originScores, weights), 6),
      confidence: fixed(Math.min(1, candidate.confidence), 4),
      origin_scores: originScores,
      reason_code: candidate.reasonCode,
      reason_params: candidate.reasonParams,
    } satisfies Partial<Insert>;
    if (same) {
      const fields: string[] = [];
      if (same.score !== values.score) fields.push('score');
      if (same.confidence !== values.confidence) fields.push('confidence');
      if (!sameScores(same.origin_scores, originScores)) fields.push('origin_scores');
      if (JSON.stringify(same.reason_params) !== JSON.stringify(values.reason_params)) {
        fields.push('reason_params');
      }
      if (fields.length === 0) continue;
      const [row] = await db
        .update(schema.productRelation)
        .set({
          ...values,
          job_run_id: run.id,
          version: sql`${schema.productRelation.version} + 1`,
          updated_by_type: 'system',
          updated_by_id: null,
        })
        .where(sql`id = ${same.id}`)
        .returning();
      if (row) changes.push({ kind: 'updated', row, fields });
      continue;
    }
    const [row] = await db
      .insert(schema.productRelation)
      .values({
        ...values,
        id: newId(),
        source_product_id: candidate.source,
        target_product_id: candidate.target,
        relation_type: candidate.type,
        origin: 'algorithm',
        origin_detail: candidate.detail,
        status: candidate.status,
        job_run_id: run.id,
        created_by_type: 'system',
        updated_by_type: 'system',
      })
      .returning();
    if (row) {
      produced.add(row.id);
      changes.push({ kind: 'created', row });
    }
  }

  const stale = rows.filter(
    (row) =>
      row.origin === 'algorithm' &&
      row.status !== 'rejected' &&
      !produced.has(row.id) &&
      ((row.origin_detail === 'copurchase' &&
        (row.relation_type === 'frequently_bought_together' ||
          row.relation_type === 'cross_sell')) ||
        (row.origin_detail === 'coview' && row.relation_type === 'alternative')),
  );
  if (stale.length > 0) {
    await db.execute(sql`
      delete from product_relation where id = any(${uuidArray(stale.map((row) => row.id))}::uuid[])`);
    for (const row of stale) changes.push({ kind: 'removed', row });
  }
  return { changes, evidence, skippedRejected };
}

async function emitChanges(run: RunRow, changes: readonly EdgeChange[]): Promise<void> {
  const correlationId = newRequestId();
  if (changes.length > PER_EDGE_EVENT_LIMIT) {
    const productIds = [...new Set(changes.map((change) => change.row.source_product_id))];
    await emitEvent({
      type: 'merchandising.relations.bulk_changed',
      subject: { id: run.id },
      data: {
        job_run_id: mjr(run.id),
        created: changes.filter((change) => change.kind === 'created').length,
        updated: changes.filter((change) => change.kind === 'updated').length,
        removed: changes.filter((change) => change.kind === 'removed').length,
        product_ids: productIds.slice(0, MAX_EVENT_PRODUCT_IDS).map(prd),
      },
      actor: SYSTEM,
      correlationId,
    });
    return;
  }
  for (const change of changes) {
    const subject = { id: change.row.id };
    if (change.kind === 'updated') {
      await emitEvent({
        type: 'merchandising.relation.updated',
        subject,
        data: { ...edgeEventData(change.row), changed_fields: change.fields },
        actor: SYSTEM,
        correlationId,
      });
    } else {
      await emitEvent({
        type:
          change.kind === 'created'
            ? 'merchandising.relation.created'
            : 'merchandising.relation.deleted',
        subject,
        data: edgeEventData(change.row),
        actor: SYSTEM,
        correlationId,
      });
    }
  }
}

/** One mining run inside the environment's scope: statistics, edges, events, the run row. */
async function mine(
  deps: MerchandisingDependencies,
  environmentId: string,
  run: RunRow,
  now: Date,
): Promise<RunRow> {
  const settings = await loadMiningSettings();
  const mined = await computeMining(deps, environmentId, settings, now);
  await checkRunning(run.id);
  await replaceStats(mined.statRows);
  await replaceRepurchase(mined.repurchase, now);
  await assertEdgeRoom(environmentId, mined.candidates.length);
  await checkRunning(run.id);
  const { changes, evidence, skippedRejected } = await materialize(
    run,
    mined.candidates,
    settings.originWeights,
  );
  await emitChanges(run, changes);
  const suggested = changes.filter(
    (change) => change.kind === 'created' && change.row.status === 'suggested',
  );
  if (suggested.length > 0) {
    await emitEvent({
      type: 'merchandising.relation.suggested',
      subject: { id: run.id },
      data: {
        job_run_id: mjr(run.id),
        count: suggested.length,
        product_ids: [...new Set(suggested.map((change) => change.row.source_product_id))]
          .slice(0, MAX_EVENT_PRODUCT_IDS)
          .map(prd),
      },
      actor: SYSTEM,
      correlationId: newRequestId(),
    });
  }
  const stats: MiningStats = {
    ...mined.counts,
    stats_rows: mined.statRows.length,
    edges_created: changes.filter((change) => change.kind === 'created').length,
    edges_updated: changes.filter((change) => change.kind === 'updated').length,
    edges_removed: changes.filter((change) => change.kind === 'removed').length,
    evidence_updated: evidence,
    suggestions: suggested.length,
    skipped_rejected: skippedRejected,
  };
  const [done] = await db
    .update(schema.relationRuleRun)
    .set({ status: 'completed', progress: '100', stats, completed_at: new Date() })
    .where(sql`id = ${run.id} and status = 'running'`)
    .returning();
  if (!done) throw new RunCancelled();
  await emitJob('merchandising.job.completed', done);
  return done;
}

async function fail(run: RunRow): Promise<void> {
  const [failed] = await db
    .update(schema.relationRuleRun)
    .set({ status: 'failed', error: 'internal', completed_at: new Date() })
    .where(sql`id = ${run.id}`)
    .returning();
  if (failed) await emitJob('merchandising.job.failed', failed);
}

/**
 * The scheduled job (`merchandising.copurchase`, every few minutes): in every environment with
 * stored baskets or a queued run, runs the queued run or the scheduled one that is due. A failed
 * run keeps the existing statistics and edges (its transaction rolls back) and is logged.
 */
export async function copurchaseTick(
  deps: MerchandisingDependencies,
  now: Date = new Date(),
  onError: (error: unknown) => void = () => undefined,
): Promise<number> {
  const environments = await runCrossEnv('merchandising_copurchase_scan', async () => {
    const found = await db.execute<{ environment_id: string; organization_id: string }>(sql`
      select e.id as environment_id, e.organization_id from environment e
       where exists (select 1 from copurchase_order o where o.environment_id = e.id)
          or exists (select 1 from relation_rule_run r
                      where r.environment_id = e.id and r.job_type = 'copurchase_mining'
                        and r.status = 'queued')`);
    return found.rows;
  });
  let ran = 0;
  for (const environment of environments) {
    const scope: Scope = {
      kind: 'environment',
      organizationId: environment.organization_id,
      environmentId: environment.environment_id,
    };
    const run = await runInScope(scope, () => claim(now));
    if (!run) continue;
    try {
      await runInScope(scope, () => mine(deps, environment.environment_id, run, now));
      ran += 1;
    } catch (error) {
      if (error instanceof RunCancelled) continue;
      onError(error);
      await runInScope(scope, () => fail(run));
    }
  }
  return ran;
}
