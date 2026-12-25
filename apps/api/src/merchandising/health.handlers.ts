import {
  COMPLEMENT_RELATION_TYPES,
  COMPLEMENTS_TARGET,
  encodePublicId,
  type merchandisingHealth,
} from '@commerce/contracts';
import { db, sql } from '@commerce/db';
import type { z } from 'zod';
import { environmentOf } from '../attributes/support.js';
import type { OperationHandler } from '../gateway/handlers.js';
import { loadMiningSettings } from './mining.js';
import type { MerchandisingDependencies } from './ports.js';

// F11 §12.9 health checklist of the overview (slice F11.18).

const UNRELATED_SHOWN = 10;
const OPPORTUNITIES_SHOWN = 5;
/** Category pairs looked at, the strongest first. */
const PAIRS_READ = 40;
/** A category pair that at least this share of the source products link is no opportunity. */
const COVERED_SHARE = 0.5;
/** Product ids per sales read. */
const SALES_BATCH = 5000;

type Opportunity = z.output<typeof merchandisingHealth.output>['opportunities'][number];

const COMPLEMENTS = sql.join(
  COMPLEMENT_RELATION_TYPES.map((type) => sql`${type}`),
  sql`, `,
);
/** One array parameter: a catalogue has more products than a statement has parameters. */
const uuids = (ids: readonly string[]) => sql`${`{${ids.join(',')}}`}::uuid[]`;

export function healthHandlers(deps: MerchandisingDependencies) {
  async function bestSellersFirst(ids: readonly string[]) {
    const units = new Map<string, number>();
    for (let i = 0; i < ids.length; i += SALES_BATCH) {
      const sold = await deps.sales.recent(ids.slice(i, i + SALES_BATCH), null);
      for (const [id, sales] of sold) units.set(id, sales.units);
    }
    return ids
      .map((id) => ({ id, units: units.get(id) ?? 0 }))
      .sort((a, b) => b.units - a.units || (a.id < b.id ? -1 : 1))
      .slice(0, UNRELATED_SHOWN);
  }

  async function opportunities(
    environmentId: string,
    byCategory: ReadonlyMap<string, string[]>,
  ): Promise<Opportunity[]> {
    const { copurchase } = await loadMiningSettings();
    const { rows } = await db.execute<{
      source: string;
      target: string;
      lift: string;
      orders: number;
    }>(sql`
      select antecedent_id as source, consequent_id as target, lift, pair_count_raw as orders
        from copurchase_stat
       where environment_id = ${environmentId} and signal = 'co_purchase' and level = 'category'
         and window_days = ${copurchase.window_days} and channel_id is null
         and antecedent_id <> consequent_id and lift >= ${copurchase.min_lift}
       order by score desc, antecedent_id, consequent_id
       limit ${PAIRS_READ}`);
    const names = await deps.categories.names(environmentId, [
      ...new Set(rows.flatMap((row) => [row.source, row.target])),
    ]);
    const found: Opportunity[] = [];
    const seen = new Set<string>();
    for (const row of rows) {
      if (found.length === OPPORTUNITIES_SHOWN) break;
      const source = names.get(row.source);
      const target = names.get(row.target);
      const sources = byCategory.get(row.source);
      const targets = byCategory.get(row.target);
      // The same pair the other way round is one opportunity.
      if (!source || !target || !sources || !targets || seen.has(`${row.target}|${row.source}`)) {
        continue;
      }
      const linked = await db.execute<{ n: number }>(sql`
        select count(distinct source_product_id)::int as n from product_relation
         where environment_id = ${environmentId} and status = 'active'
           and relation_type in (${COMPLEMENTS})
           and source_product_id = any(${uuids(sources)})
           and target_product_id = any(${uuids(targets)})`);
      const covered = linked.rows[0]?.n ?? 0;
      if (covered / sources.length >= COVERED_SHARE) continue;
      seen.add(`${row.source}|${row.target}`);
      found.push({
        source_category: { id: encodePublicId('cat', row.source), name: source },
        target_category: { id: encodePublicId('cat', row.target), name: target },
        lift: row.lift,
        orders: row.orders,
        products: sources.length,
        covered,
      });
    }
    return found;
  }

  return {
    get: (async (_input, context) => {
      const environment = environmentOf(context);
      const products = await deps.products.active(environment.id);
      const active = uuids(products.map((product) => product.id));
      const related = await db.execute<{ id: string; complements: number }>(sql`
        select source_product_id as id,
               (count(distinct target_product_id)
                 filter (where relation_type in (${COMPLEMENTS})))::int as complements
          from product_relation
         where environment_id = ${environment.id} and status = 'active'
           and source_product_id = any(${active}) and target_product_id = any(${active})
         group by source_product_id`);
      const linked = new Set(related.rows.map((row) => row.id));
      const unrelated = products.filter((product) => !linked.has(product.id));
      const shown = await bestSellersFirst(unrelated.map((product) => product.id));
      const summaries = await deps.products.find(
        environment.id,
        shown.map((product) => product.id),
      );
      const byCategory = new Map<string, string[]>();
      for (const { id, category_id } of products) {
        if (category_id === null) continue;
        const ids = byCategory.get(category_id);
        if (ids === undefined) byCategory.set(category_id, [id]);
        else ids.push(id);
      }
      const lastRun = await db.execute<{ orders: number | null }>(sql`
        select (stats->>'orders')::int as orders from relation_rule_run
         where environment_id = ${environment.id} and job_type = 'copurchase_mining'
           and status = 'completed'
         order by created_at desc limit 1`);
      return {
        products: products.length,
        with_complements: related.rows.filter((row) => row.complements >= COMPLEMENTS_TARGET)
          .length,
        without_relations: unrelated.length,
        unrelated: shown.flatMap(({ id, units }) => {
          const summary = summaries.get(id);
          return summary === undefined
            ? []
            : [{ product: { ...summary, id: encodePublicId('prd', id) }, units_30d: units }];
        }),
        opportunities: await opportunities(environment.id, byCategory),
        orders: lastRun.rows[0]?.orders ?? null,
      };
    }) satisfies OperationHandler<typeof merchandisingHealth>,
  };
}
