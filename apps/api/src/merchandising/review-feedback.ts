import { db, sql } from '@commerce/db';
import type { MerchandisingDependencies } from './ports.js';

// F11 §8.7.1 explicit feedback for the mined sources: decisions on co-purchase and co-view edges
// per (origin detail, relation type, source category, target category). Nothing is stored; the
// decisions are the reviewed edges themselves.

/** Decisions of a bucket that count, the latest ones. */
const ROLLING_DECISIONS = 200;
/** Decisions read per run, the latest ones. */
const MAX_DECISIONS = 20_000;
const MAX_REJECT_RATE = 0.5;

export type Decision = { bucket: string; approved: boolean };

export const bucketOf = (
  detail: string,
  type: string,
  sourceCategory: string | null,
  targetCategory: string | null,
) => [detail, type, sourceCategory ?? '', targetCategory ?? ''].join('|');

/** Buckets with enough decisions (latest first) of which more than half are rejections. */
export function mostlyRejected(decisions: readonly Decision[], minDecisions: number): Set<string> {
  const buckets = new Map<string, { total: number; rejected: number }>();
  for (const { bucket, approved } of decisions) {
    const counts = buckets.get(bucket) ?? { total: 0, rejected: 0 };
    if (counts.total >= ROLLING_DECISIONS) continue;
    counts.total += 1;
    if (!approved) counts.rejected += 1;
    buckets.set(bucket, counts);
  }
  return new Set(
    [...buckets]
      .filter(
        ([, { total, rejected }]) => total >= minDecisions && rejected / total > MAX_REJECT_RATE,
      )
      .map(([bucket]) => bucket),
  );
}

export async function heldBuckets(
  deps: MerchandisingDependencies,
  environmentId: string,
  feedback: { adaptive_thresholds: boolean; min_decisions: number },
): Promise<Set<string>> {
  if (!feedback.adaptive_thresholds) return new Set();
  const { rows } = await db.execute<{
    source: string;
    target: string;
    detail: string;
    type: string;
    approved: boolean;
  }>(sql`
    select source_product_id as source, target_product_id as target, origin_detail as detail,
           relation_type as type, status = 'active' as approved
      from product_relation
     where environment_id = ${environmentId} and origin_detail in ('copurchase', 'coview')
       and status in ('active', 'rejected') and reviewed_at is not null
     order by reviewed_at desc, id
     limit ${MAX_DECISIONS}`);
  if (rows.length < feedback.min_decisions) return new Set();
  const kinds = new Map<string, string | null>();
  const ids = [...new Set(rows.flatMap((row) => [row.source, row.target]))];
  for (let i = 0; i < ids.length; i += 1000) {
    const part = await deps.products.kinds(environmentId, ids.slice(i, i + 1000));
    for (const [id, kind] of part) kinds.set(id, kind.category_id);
  }
  return mostlyRejected(
    rows.map((row) => ({
      bucket: bucketOf(
        row.detail,
        row.type,
        kinds.get(row.source) ?? null,
        kinds.get(row.target) ?? null,
      ),
      approved: row.approved,
    })),
    feedback.min_decisions,
  );
}
