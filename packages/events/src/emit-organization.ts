import {
  MAX_EVENT_PAYLOAD_BYTES,
  eventRegistry,
  type EventActorType,
  type EventRegistry,
} from '@commerce/contracts';
import { currentScope, db, newId, sql } from '@commerce/db';
import { EventEmitError } from './emit.js';

/**
 * Organization-level events (F02 §10: `organization.*`, `member.*`, `role.*`, `invitation.*`) have
 * no environment, so they cannot go to `domain_event`. They are written to `organization_event`,
 * its organization-scoped twin, in the caller's own transaction with the same guarantees as
 * `emitEvent` (BR-F04-80): declared type, payload checked against its schema, rolled back with the
 * business write. The relay does not publish them yet; the first consumer (F03 billing, the
 * mailer) adds that (F02 OQ-F02-01).
 */

export type EmitOrganizationInput = {
  type: string;
  /** Which resource changed; `id` is its UUID. */
  subject: { id: string; type?: string };
  /** The resource snapshot after the change, in the latest schema version. */
  data: unknown;
  changes?: Record<string, unknown>;
  actor: { type: EventActorType; id: string | null };
  actorVia?: Record<string, unknown> | undefined;
  correlationId?: string;
  causationId?: string;
  occurredAt?: Date;
};

export async function emitOrganizationEvent(
  input: EmitOrganizationInput,
  registry: EventRegistry = eventRegistry,
): Promise<{ id: string; subjectSequence: number }> {
  const scope = currentScope();
  if (scope?.kind !== 'organization' && scope?.kind !== 'environment') {
    throw new EventEmitError(
      'Organization events are emitted inside an organization scope (runInScope).',
    );
  }
  const definition = registry.get(input.type);
  if (!definition) throw new EventEmitError(`Event type "${input.type}" is not declared.`);
  const subjectType = input.subject.type ?? definition.subjectType;
  if (subjectType !== definition.subjectType) {
    throw new EventEmitError(
      `Event "${input.type}" is about a ${definition.subjectType}, not a ${subjectType}.`,
    );
  }
  const parsed = definition.data.safeParse(input.data);
  if (!parsed.success) {
    throw new EventEmitError(`Payload of "${input.type}" is invalid: ${parsed.error.message}`);
  }
  const data = JSON.stringify(parsed.data);
  const bytes = Buffer.byteLength(data);
  if (bytes > MAX_EVENT_PAYLOAD_BYTES) {
    throw new EventEmitError(`Payload of "${input.type}" is ${String(bytes)} bytes (max 1 MB).`);
  }

  const counter = await db.execute<{ last_sequence: string }>(sql`
    insert into organization_event_subject_counter (organization_id, subject_id, last_sequence)
    values (${scope.organizationId}::uuid, ${input.subject.id}::uuid, 1)
    on conflict (organization_id, subject_id)
    do update set last_sequence = organization_event_subject_counter.last_sequence + 1
    returning last_sequence`);
  const subjectSequence = Number(counter.rows[0]?.last_sequence);

  const inserted = await db.execute<{ id: string }>(sql`
    insert into organization_event
      (id, organization_id, type, schema_version, occurred_at, actor_type, actor_id, actor_via,
       subject_type, subject_id, subject_sequence, data, changes, correlation_id, causation_id,
       payload_bytes)
    values
      (${newId()}::uuid, ${scope.organizationId}::uuid, ${input.type}, ${definition.schemaVersion},
       ${input.occurredAt ?? new Date()}, ${input.actor.type}, ${input.actor.id}::uuid,
       ${input.actorVia === undefined ? null : JSON.stringify(input.actorVia)}::jsonb,
       ${subjectType}, ${input.subject.id}::uuid, ${subjectSequence}, ${data}::jsonb,
       ${input.changes === undefined ? null : JSON.stringify(input.changes)}::jsonb,
       ${input.correlationId ?? null}, ${input.causationId ?? null}::uuid, ${bytes})
    returning id`);
  const id = inserted.rows[0]?.id;
  if (!id) throw new EventEmitError('The event was not written.');
  return { id, subjectSequence };
}
