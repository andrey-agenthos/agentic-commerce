import { randomUUID } from 'node:crypto';
import { encodePublicId } from '@commerce/contracts';
import {
  and,
  db,
  eq,
  inArray,
  isNull,
  runCrossEnv,
  runInScope,
  schema,
  sql,
  type SQL,
} from '@commerce/db';
import { emit, type EventContext } from '../attributes/support.js';
import { catalogueUnitPrice, isLive } from './engine/engine.js';
import { CANDIDATE_STATUSES, isPublic, loadPromotions } from './engine/loader.js';
import type { PromotionConfig } from './engine/types.js';
import { catalogueFacts, type CatalogueFactsSource, type VariantFacts } from './facts.js';
import { numeric, units } from './money.js';
import type { DiscountedPriceWriter } from './ports.js';
import { evaluatePredicate, type PredicateNode } from './predicate.js';
import { enqueueRefresh } from './refresh-queue.js';
import { loadSettings } from './settings.js';

// F13 §8.12.2 – §8.12.3 (slice F13.4): materialization of `promotion_rule_variant`, the promotion
// price cache written through F07 `set_discounted_prices`, the refresh queue that drives both, and
// the read path guard.
//
// Membership is decided by the same three-valued evaluator and catalogue facts as the engine, so
// the two cannot disagree. Channel-dependent leaves (price, on_sale, is_published) are unknown
// without a channel: such variants are kept as candidates and the price cache and engine check
// the predicate again per channel.

export const DISCOUNTS_REFRESH_JOB = 'discounts.refresh';

type DiscountRefreshKind = schema.DiscountRefreshKind;

/** F07 takes at most this many rows per `set_discounted_prices` call. */
const PRICE_CHUNK = 1000;
const PRODUCT_PAGE = 200;
const ZERO_UUID = '00000000-0000-0000-0000-000000000000';

const systemContext = (): EventContext => ({
  requestId: randomUUID(),
  principal: { actor: { type: 'system', id: null } },
});

const uuidList = (ids: readonly string[]) =>
  sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  );

type MatchRow = {
  promotion_id: string;
  promotion_rule_id: string;
  bundle_group_id: string | null;
  variant_id: string;
  product_id: string;
  is_excluded: boolean;
};

const keyOf = (row: Pick<MatchRow, 'promotion_rule_id' | 'bundle_group_id' | 'variant_id'>) =>
  `${row.promotion_rule_id}|${row.bundle_group_id ?? ''}|${row.variant_id}`;

type Selector = {
  p: PromotionConfig;
  ruleId: string;
  groupId: string | null;
  node: PredicateNode | null;
};

/** The selectors of a promotion that are materialized: catalogue predicates and group selectors. */
function selectorsOf(p: PromotionConfig): Selector[] {
  const out: Selector[] = [];
  for (const rule of p.rules) {
    if (rule.catalogue_predicate !== null || p.type === 'catalogue') {
      out.push({ p, ruleId: rule.id, groupId: null, node: rule.catalogue_predicate });
    }
    for (const group of rule.groups) {
      out.push({ p, ruleId: rule.id, groupId: group.id, node: group.selector });
    }
  }
  return out;
}

/** The rows the selectors give for some variants (a predicate result other than FALSE matches). */
function desiredRows(selectors: readonly Selector[], facts: readonly VariantFacts[]): MatchRow[] {
  const out: MatchRow[] = [];
  for (const item of facts) {
    const view = catalogueFacts(item);
    const excluded = new Map<string, boolean>();
    for (const selector of selectors) {
      if (selector.node !== null && evaluatePredicate(selector.node, view) === 'false') continue;
      let isExcluded = excluded.get(selector.p.id);
      if (isExcluded === undefined) {
        isExcluded =
          selector.p.exclude_predicate !== null &&
          evaluatePredicate(selector.p.exclude_predicate, view) === 'true';
        excluded.set(selector.p.id, isExcluded);
      }
      out.push({
        promotion_id: selector.p.id,
        promotion_rule_id: selector.ruleId,
        bundle_group_id: selector.groupId,
        variant_id: item.variant_id,
        product_id: item.product_id,
        is_excluded: isExcluded,
      });
    }
  }
  return out;
}

type Changes = Map<string, { promotionId: string; added: number; removed: number }>;

/** Writes the difference between stored and desired rows; returns the counts per rule. */
async function applyDiff(
  existing: readonly MatchRow[],
  desired: readonly MatchRow[],
): Promise<Changes> {
  const changes: Changes = new Map();
  const count = (row: MatchRow, field: 'added' | 'removed') => {
    const entry = changes.get(row.promotion_rule_id) ?? {
      promotionId: row.promotion_id,
      added: 0,
      removed: 0,
    };
    entry[field] += 1;
    changes.set(row.promotion_rule_id, entry);
  };
  const stored = new Map(existing.map((row) => [keyOf(row), row]));
  const wanted = new Map(desired.map((row) => [keyOf(row), row]));
  const inserts = desired.filter((row) => !stored.has(keyOf(row)));
  const deletes = existing.filter((row) => !wanted.has(keyOf(row)));
  const flips = desired.filter((row) => {
    const before = stored.get(keyOf(row));
    return before !== undefined && before.is_excluded !== row.is_excluded;
  });
  for (let at = 0; at < inserts.length; at += PRICE_CHUNK) {
    await db
      .insert(schema.promotionRuleVariant)
      .values(inserts.slice(at, at + PRICE_CHUNK))
      .onConflictDoNothing();
  }
  const groups = new Map<string, MatchRow[]>();
  const add = (row: MatchRow, mode: 'd' | 'f') => {
    const key = `${row.promotion_rule_id}|${row.bundle_group_id ?? ''}|${String(row.is_excluded)}|${mode}`;
    const list = groups.get(key) ?? [];
    list.push(row);
    groups.set(key, list);
  };
  for (const row of deletes) add(row, 'd');
  for (const row of flips) add(row, 'f');
  for (const [key, rows] of groups) {
    const first = rows[0] as MatchRow;
    const where = sql`promotion_rule_id = ${first.promotion_rule_id}
      and coalesce(bundle_group_id, ${ZERO_UUID}::uuid) = ${first.bundle_group_id ?? ZERO_UUID}::uuid
      and variant_id in (${uuidList(rows.map((row) => row.variant_id))})`;
    if (key.endsWith('|d')) {
      await db.execute(sql`delete from promotion_rule_variant where ${where}`);
    } else {
      await db.execute(
        sql`update promotion_rule_variant set is_excluded = ${first.is_excluded}, matched_at = now() where ${where}`,
      );
    }
  }
  for (const row of inserts) count(row, 'added');
  for (const row of deletes) count(row, 'removed');
  return changes;
}

async function emitChanges(context: EventContext, changes: Changes): Promise<void> {
  for (const [ruleId, change] of [...changes].sort(([a], [b]) => a.localeCompare(b))) {
    if (change.added === 0 && change.removed === 0) continue;
    await emit(context, 'promotion.matches_changed', change.promotionId, {
      promotion_id: encodePublicId('prm', change.promotionId),
      rule_id: encodePublicId('prr', ruleId),
      added_count: change.added,
      removed_count: change.removed,
    });
  }
}

async function storedRows(where: SQL): Promise<MatchRow[]> {
  const rows = await db.execute<MatchRow>(sql`
    select promotion_id, promotion_rule_id, bundle_group_id, variant_id, product_id, is_excluded
    from promotion_rule_variant where ${where}`);
  return rows.rows;
}

export type PriceRow = {
  variant_id: string;
  channel_id: string;
  discounted_price: string | null;
  promotion_id: string | null;
  next_boundary_at: Date | null;
};

const budgetExhausted = (p: PromotionConfig, channelId: string): boolean => {
  const budget = units(p.budget_amounts[channelId]);
  return budget !== null && (units(p.discount_totals[channelId]) ?? 0n) >= budget;
};

const promotionOrder = (a: PromotionConfig, b: PromotionConfig): number =>
  b.priority - a.priority ||
  a.created_at.getTime() - b.created_at.getTime() ||
  a.id.localeCompare(b.id);

export type CatalogueCacheDependencies = {
  facts: CatalogueFactsSource;
  pricing: DiscountedPriceWriter;
  now: () => Date;
};

export function catalogueCache(deps: CatalogueCacheDependencies) {
  /** §8.12.2 `materialize`: every selector of one promotion against the whole catalogue. */
  async function materializePromotion(context: EventContext, promotionId: string): Promise<void> {
    const [p] = await loadPromotions(eq(schema.promotion.id, promotionId));
    const existing = await storedRows(sql`promotion_id = ${promotionId}::uuid`);
    const candidate =
      p !== undefined && (CANDIDATE_STATUSES as readonly string[]).includes(p.status);
    const selectors = candidate ? selectorsOf(p) : [];
    const desired: MatchRow[] = [];
    if (selectors.length > 0) {
      let after: string | null = null;
      for (;;) {
        const ids = await deps.facts.productIds(after, PRODUCT_PAGE);
        if (ids.length === 0) break;
        desired.push(...desiredRows(selectors, await deps.facts.forProducts(ids)));
        after = ids.at(-1) ?? null;
        if (ids.length < PRODUCT_PAGE) break;
      }
    }
    const changes = await applyDiff(existing, desired);
    if (p) await emitChanges(context, changes);
    if (!p || p.type === 'catalogue') {
      // Status, window or values may have changed: every variant the promotion matched or matches.
      await enqueueRefresh('variant', [
        ...existing.map((row) => row.variant_id),
        ...desired.map((row) => row.variant_id),
      ]);
    }
  }

  /** §8.12.2 `incremental`: the products' variants against every candidate promotion. */
  async function rematchProducts(
    context: EventContext,
    productIds: readonly string[],
  ): Promise<void> {
    if (productIds.length === 0) return;
    const promotions = await loadPromotions(
      inArray(schema.promotion.status, [...CANDIDATE_STATUSES]),
    );
    const selectors = promotions.flatMap(selectorsOf);
    const facts = await deps.facts.forProducts(productIds);
    const existing = await storedRows(sql`product_id in (${uuidList(productIds)})`);
    const changes = await applyDiff(existing, desiredRows(selectors, facts));
    await emitChanges(context, changes);
    await enqueueRefresh('variant', [
      ...facts.map((item) => item.variant_id),
      ...existing.map((row) => row.variant_id),
    ]);
  }

  /**
   * §8.12.3 the promotion price of variants per channel at `now` and the next boundary. Only
   * public catalogue promotions count (no code, no customer restriction).
   */
  async function computePrices(
    facts: readonly VariantFacts[],
    now: Date,
    channelId?: string,
  ): Promise<PriceRow[]> {
    if (facts.length === 0) return [];
    const matches = await db
      .select({
        variant_id: schema.promotionRuleVariant.variant_id,
        rule_id: schema.promotionRuleVariant.promotion_rule_id,
        promotion_id: schema.promotionRuleVariant.promotion_id,
      })
      .from(schema.promotionRuleVariant)
      .where(
        and(
          inArray(
            schema.promotionRuleVariant.variant_id,
            facts.map((item) => item.variant_id),
          ),
          isNull(schema.promotionRuleVariant.bundle_group_id),
          eq(schema.promotionRuleVariant.is_excluded, false),
        ),
      );
    const promotionIds = [...new Set(matches.map((row) => row.promotion_id))];
    const promotions =
      promotionIds.length === 0
        ? []
        : (
            await loadPromotions(
              and(
                inArray(schema.promotion.id, promotionIds),
                eq(schema.promotion.type, 'catalogue'),
                inArray(schema.promotion.status, [...CANDIDATE_STATUSES]),
              ),
              channelId ? { channelId } : {},
            )
          )
            .filter(isPublic)
            .sort(promotionOrder);
    const currencies = [
      ...new Set(facts.flatMap((item) => Object.values(item.channels).map((c) => c.currency))),
    ];
    const decimals = new Map<string, number>();
    if (currencies.length > 0) {
      const rows = await db
        .select({ code: schema.currency.code, decimals: schema.currency.decimals })
        .from(schema.currency)
        .where(inArray(schema.currency.code, currencies));
      for (const row of rows) decimals.set(row.code, row.decimals);
    }
    const rulesOf = new Map<string, Set<string>>();
    for (const row of matches) {
      const set = rulesOf.get(row.variant_id) ?? new Set<string>();
      set.add(row.rule_id);
      rulesOf.set(row.variant_id, set);
    }
    const out: PriceRow[] = [];
    for (const item of facts) {
      const matched = rulesOf.get(item.variant_id) ?? new Set<string>();
      const channels = Object.keys(item.channels)
        .filter((id) => channelId === undefined || id === channelId)
        .sort();
      for (const channel of channels) {
        const listing = item.channels[channel];
        if (!listing) continue;
        const base = units(listing.price);
        const places = decimals.get(listing.currency) ?? 2;
        let best: { price: bigint; p: PromotionConfig } | null = null;
        let boundary: Date | null = null;
        const view = catalogueFacts(item, {
          id: channel,
          currency: listing.currency,
          basePrice: listing.price,
        });
        for (const p of promotions) {
          const rules = p.rules.filter((rule) => matched.has(rule.id) && rule.channels[channel]);
          if (rules.length === 0) continue;
          if (p.status !== 'paused') {
            for (const at of [p.starts_at, p.ends_at]) {
              if (at && at.getTime() > now.getTime() && (!boundary || at < boundary)) boundary = at;
            }
          }
          if (base === null || !isLive(p, now) || budgetExhausted(p, channel)) continue;
          if (p.exclude_predicate && evaluatePredicate(p.exclude_predicate, view) === 'true') {
            continue;
          }
          for (const rule of rules) {
            if (
              rule.catalogue_predicate !== null &&
              evaluatePredicate(rule.catalogue_predicate, view) !== 'true'
            ) {
              continue;
            }
            const price = catalogueUnitPrice(rule, channel, base, places);
            if (price === null || price >= base) continue;
            if (best === null || price < best.price) best = { price, p };
          }
        }
        out.push({
          variant_id: item.variant_id,
          channel_id: channel,
          discounted_price: best ? numeric(best.price) : null,
          promotion_id: best?.p.id ?? null,
          next_boundary_at: boundary,
        });
      }
    }
    return out;
  }

  /** §8.12.3 `price_cache_refresh`: computes, records the boundaries and writes through F07. */
  async function refreshPrices(
    context: EventContext,
    environmentId: string,
    variantIds: readonly string[],
  ): Promise<void> {
    if (variantIds.length === 0) return;
    const now = deps.now();
    const settings = await loadSettings(environmentId);
    const facts = await deps.facts.forVariants(variantIds);
    const gone = variantIds.filter((id) => !facts.has(id));
    if (gone.length > 0) {
      await db.execute(
        sql`delete from discount_price_state where variant_id in (${uuidList(gone)})`,
      );
    }
    const computed = await computePrices([...facts.values()], now);
    const rows = settings.catalogue_price_cache_enabled
      ? computed
      : computed.map((row) => ({ ...row, discounted_price: null, promotion_id: null }));
    for (let at = 0; at < rows.length; at += PRICE_CHUNK) {
      const chunk = rows.slice(at, at + PRICE_CHUNK);
      await db.execute(sql`
        insert into discount_price_state (variant_id, channel_id, refreshed_at, next_boundary_at)
        values ${sql.join(
          chunk.map(
            (row) =>
              sql`(${row.variant_id}::uuid, ${row.channel_id}::uuid, ${now}, ${row.next_boundary_at})`,
          ),
          sql`, `,
        )}
        on conflict (variant_id, channel_id) do update
          set refreshed_at = excluded.refreshed_at, next_boundary_at = excluded.next_boundary_at`);
      const results = await deps.pricing.setDiscountedPrices(
        context,
        chunk.map(({ variant_id, channel_id, discounted_price, promotion_id }) => ({
          variant_id,
          channel_id,
          discounted_price,
          promotion_id,
        })),
      );
      const byChannel = new Map<string, string[]>();
      for (const result of results) {
        if (result.outcome !== 'changed') continue;
        byChannel.set(result.channel_id, [
          ...(byChannel.get(result.channel_id) ?? []),
          result.variant_id,
        ]);
      }
      for (const [channel, ids] of [...byChannel].sort(([a], [b]) => a.localeCompare(b))) {
        await emit(context, 'product.discounted_prices_recalculated', channel, {
          variant_ids: ids.map((id) => encodePublicId('var', id)),
          channel_id: encodePublicId('chn', channel),
        });
      }
    }
  }

  /**
   * Drains the queue of the environment in scope: promotions first, then products, then price
   * refreshes (which the first two enqueue). Variants whose boundary passed are queued too.
   */
  async function drainEnvironment(environmentId: string, rounds = 20): Promise<number> {
    const context = systemContext();
    let handled = 0;
    await db.execute(sql`
      insert into discount_refresh_queue (kind, subject_id, requested_at)
      select distinct 'variant', variant_id, now() from discount_price_state
      where next_boundary_at is not null and next_boundary_at <= ${deps.now()}
      on conflict (kind, subject_id) do nothing`);
    for (let round = 0; round < rounds; round += 1) {
      const claimed = await db.execute<{ kind: DiscountRefreshKind; subject_id: string }>(sql`
        delete from discount_refresh_queue where (kind, subject_id) in (
          select kind, subject_id from discount_refresh_queue
          order by case kind when 'promotion' then 0 when 'product' then 1 else 2 end, requested_at
          limit ${PRICE_CHUNK} for update skip locked)
        returning kind, subject_id`);
      if (claimed.rows.length === 0) break;
      handled += claimed.rows.length;
      const of = (kind: DiscountRefreshKind) =>
        claimed.rows
          .filter((row) => row.kind === kind)
          .map((row) => row.subject_id)
          .sort();
      for (const id of of('promotion')) await materializePromotion(context, id);
      await rematchProducts(context, of('product'));
      await refreshPrices(context, environmentId, of('variant'));
    }
    return handled;
  }

  /** The `discounts.refresh` job: every environment with queued work or a passed boundary. */
  async function tick(): Promise<number> {
    const now = deps.now();
    const due = await runCrossEnv('discount_refresh_claim', async () => {
      const rows = await db.execute<{ environment_id: string; organization_id: string }>(sql`
        select distinct q.environment_id, e.organization_id from (
          select environment_id from discount_refresh_queue
          union
          select environment_id from discount_price_state
            where next_boundary_at is not null and next_boundary_at <= ${now}
        ) q join environment e on e.id = q.environment_id`);
      return rows.rows;
    });
    let handled = 0;
    for (const item of due) {
      handled += await runInScope(
        {
          kind: 'environment',
          organizationId: item.organization_id,
          environmentId: item.environment_id,
        },
        () => drainEnvironment(item.environment_id),
      );
    }
    return handled;
  }

  /**
   * The read path guard: the live promotion price of the variants whose cached price has passed a
   * boundary (start or end of a promotion), and a refresh queued for them.
   */
  async function guard(
    environmentId: string,
    variantIds: readonly string[],
    channelId: string,
  ): Promise<Map<string, { discounted_price: string | null; promotion_id: string | null }>> {
    const out = new Map<string, { discounted_price: string | null; promotion_id: string | null }>();
    if (variantIds.length === 0) return out;
    const now = deps.now();
    const due = await db.execute<{ variant_id: string }>(sql`
      select variant_id from discount_price_state
      where channel_id = ${channelId}::uuid and variant_id in (${uuidList(variantIds)})
        and next_boundary_at is not null and next_boundary_at <= ${now}`);
    const ids = due.rows.map((row) => row.variant_id);
    if (ids.length === 0) return out;
    await enqueueRefresh('variant', ids);
    if (!(await loadSettings(environmentId)).catalogue_price_cache_enabled) return out;
    const facts = await deps.facts.forVariants(ids);
    for (const row of await computePrices([...facts.values()], now, channelId)) {
      out.set(row.variant_id, {
        discounted_price: row.discounted_price,
        promotion_id: row.promotion_id,
      });
    }
    return out;
  }

  return {
    materializePromotion,
    rematchProducts,
    computePrices,
    refreshPrices,
    drainEnvironment,
    tick,
    guard,
  };
}
export type CatalogueCache = ReturnType<typeof catalogueCache>;

/** The F07 read path guard port (§8.12.3) served by the price cache. */
export class DiscountPriceGuard {
  readonly #cache: CatalogueCache;

  constructor(deps: CatalogueCacheDependencies) {
    this.#cache = catalogueCache(deps);
  }

  live(
    environmentId: string,
    variantIds: readonly string[],
    channelId: string,
  ): Promise<Map<string, { discounted_price: string | null; promotion_id: string | null }>> {
    return this.#cache.guard(environmentId, variantIds, channelId);
  }
}
