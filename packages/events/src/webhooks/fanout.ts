import {
  evaluatePredicate,
  parsePredicate,
  type EventEnvelope,
  type EventRegistry,
  eventRegistry,
} from '@commerce/contracts';
import { db, runInScope, schema, sql } from '@commerce/db';
import { shape, subscriptionMatches, webhookEnvelope } from './shape.js';

/**
 * F04 §8.9. The `webhooks` consumer: for an event, create one delivery per matching, active or
 * paused async endpoint. Idempotent: `webhook_delivery_event_once_uq` makes a consumer retry a no-op.
 * Disabled endpoints get no deliveries (replay recovers them); paused ones hold theirs (7.4).
 */
export async function fanOutEvent(
  event: EventEnvelope,
  registry: EventRegistry = eventRegistry,
): Promise<{ created: number }> {
  // Test events go only to their target, created by `webhook_endpoint.send_test`.
  if (event.is_test) return { created: 0 };
  const definition = registry.get(event.type);
  if (definition?.webhookSubscribable === false) return { created: 0 };
  const sensitive = definition?.sensitive === true;
  const scope = {
    kind: 'environment' as const,
    organizationId: event.organization_id,
    environmentId: event.environment_id,
  };
  return runInScope(scope, async () => {
    const rows = await db
      .select({ endpoint: schema.webhookEndpoint, subscription: schema.webhookSubscription })
      .from(schema.webhookSubscription)
      .innerJoin(
        schema.webhookEndpoint,
        sql`${schema.webhookEndpoint.id} = ${schema.webhookSubscription.webhook_endpoint_id}`,
      )
      .where(
        sql`${schema.webhookEndpoint.kind} = 'async' and ${schema.webhookEndpoint.status} <> 'disabled'`,
      );
    const matched = new Map<string, (typeof rows)[number]>();
    for (const row of rows) {
      if (!subscriptionMatches(row.subscription.event_type, event.type, { sensitive })) continue;
      if (matched.has(row.endpoint.id)) continue;
      matched.set(row.endpoint.id, row);
    }
    let created = 0;
    for (const { endpoint, subscription } of matched.values()) {
      if (subscription.filter) {
        const predicate = parsePredicate(subscription.filter, { fieldPrefix: 'filter' });
        const document = webhookEnvelope(event, endpoint.api_version);
        if (!evaluatePredicate(predicate, document)) continue;
      }
      const shaped = shape(event, endpoint);
      const inserted = await db
        .insert(schema.webhookDelivery)
        .values({
          webhook_endpoint_id: endpoint.id,
          kind: 'event',
          domain_event_id: event.id,
          event_type: event.type,
          subject_type: event.subject.type,
          subject_id: event.subject.id,
          subject_sequence: event.subject_sequence,
          payload: shaped.payload,
          payload_bytes: shaped.bytes,
          status: 'pending',
          next_attempt_at: new Date(),
          correlation_id: event.correlation_id,
        })
        .onConflictDoNothing()
        .returning({ id: schema.webhookDelivery.id });
      created += inserted.length;
    }
    return { created };
  });
}
