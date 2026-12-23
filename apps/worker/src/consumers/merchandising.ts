import { decodePublicId, type EventEnvelope } from '@commerce/contracts';
import { db, runInScope, sql } from '@commerce/db';
import type { ConsumerDefinition } from '@commerce/events';

/**
 * F11 §8.3.2 incremental rule materialization (slice F11.4): a changed product gets a queued run of
 * every active relation rule with the product as a source, merged into a run already queued for
 * other products (≤ 500 per run). The API job `merchandising.rules` runs them; products as
 * targets of other sources follow with the nightly full run.
 */
const WATCHED = [
  'product.created',
  'product.updated',
  'product.published',
  'product.restored',
  'product.type_changed',
  'product.channel_listing.updated',
  'variant.created',
  'variant.updated',
  'variant.price_changed',
];

/** The product an event is about (raw id), or null. */
export function merchandisingProductOf(envelope: EventEnvelope): string | null {
  if (envelope.type.startsWith('product.')) return envelope.subject.id;
  const data = (envelope.data ?? {}) as Record<string, unknown>;
  const productId = data['product_id'];
  return typeof productId === 'string' ? (decodePublicId('prd', productId) ?? null) : null;
}

/** Queues rule runs for the product; the same statements as `queueProductChanges` of the API. */
export async function queueRuleRuns(productId: string): Promise<number> {
  const ids = JSON.stringify([productId]);
  const merged = await db.execute(sql`
    update relation_rule_run r
       set scope = jsonb_build_object('product_ids', (
             select jsonb_agg(distinct value) from jsonb_array_elements_text(r.scope->'product_ids' || ${ids}::jsonb)))
     where r.status = 'queued' and r.trigger = 'product_change' and r.rule_id is not null
       and jsonb_array_length(r.scope->'product_ids') < 500
       and r.rule_id in (select id from relation_rule where status = 'active')`);
  const inserted = await db.execute(sql`
    insert into relation_rule_run (id, job_type, rule_id, trigger, scope, status, created_by_type)
    select gen_random_uuid(), 'rule_materialization', rr.id, 'product_change',
           jsonb_build_object('product_ids', ${ids}::jsonb), 'queued', 'system'
      from relation_rule rr
     where rr.status = 'active'
       and not exists (select 1 from relation_rule_run q where q.rule_id = rr.id
                         and q.status = 'queued' and q.trigger = 'product_change'
                         and jsonb_array_length(q.scope->'product_ids') < 500)`);
  return (merged.rowCount ?? 0) + (inserted.rowCount ?? 0);
}

export const merchandisingRulesConsumer: ConsumerDefinition = {
  // F04 §9.9.3 catalog: `recommendations` is the F11 consumer.
  key: 'recommendations',
  types: WATCHED,
  async handle(envelope, { scope }) {
    if (scope.kind !== 'environment') return;
    const productId = merchandisingProductOf(envelope);
    if (productId === null) return;
    await runInScope(scope, () => queueRuleRuns(productId));
  },
};
