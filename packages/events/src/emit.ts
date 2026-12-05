import {
  MAX_EVENT_PAYLOAD_BYTES,
  eventRegistry,
  type EventActorType,
  type EventRegistry,
} from '@commerce/contracts';
import { currentScope, db, newId, sql } from '@commerce/db';

/**
 * The only way a module publishes a domain event (BR-F04-80, S-10): the event is written to
 * `domain_event` in the caller's own transaction. If the business write rolls back, so does the
 * event (AC-F04-17); nothing reaches the bus until the relay finds it committed.
 */

export type EmitInput = {
  type: string;
  /** Which resource changed; `id` is its UUID. `type` defaults to the declared subject type. */
  subject: { id: string; type?: string };
  /** The resource snapshot after the change, in the latest schema version. */
  data: unknown;
  /** For `*.updated`: `{ field: [old, new] }` of top-level scalar fields (01 §9.1). */
  changes?: Record<string, unknown>;
  actor: { type: EventActorType; id: string | null };
  actorVia?: Record<string, unknown>;
  channelId?: string;
  /** The request id of the call that caused this (`context.requestId`). */
  correlationId?: string;
  /** The event that caused this one (automation chains). */
  causationId?: string;
  isTest?: boolean;
  occurredAt?: Date;
};

export type EmittedEvent = { id: string; subjectSequence: number };

export class EventEmitError extends Error {
  override readonly name = 'EventEmitError';
}

/**
 * Writes an event inside the current environment scope. Throws `EventEmitError` for an
 * undeclared type, a payload that does not match its schema or exceeds 1 MB (BR-F04-82), or a
 * missing channel on a channel-scoped event: these are programming mistakes, not request errors.
 */
export async function emitEvent(
  input: EmitInput,
  registry: EventRegistry = eventRegistry,
): Promise<EmittedEvent> {
  const scope = currentScope();
  if (scope?.kind !== 'environment') {
    throw new EventEmitError('Events are emitted inside an environment scope (runInScope).');
  }
  const definition = registry.get(input.type);
  if (!definition) throw new EventEmitError(`Event type "${input.type}" is not declared.`);
  const subjectType = input.subject.type ?? definition.subjectType;
  if (subjectType !== definition.subjectType) {
    throw new EventEmitError(
      `Event "${input.type}" is about a ${definition.subjectType}, not a ${subjectType}.`,
    );
  }
  if (definition.channelScoped && input.channelId === undefined) {
    throw new EventEmitError(`Event "${input.type}" is channel-scoped and needs a channelId.`);
  }
  const parsed = definition.data.safeParse(input.data);
  if (!parsed.success) {
    throw new EventEmitError(`Payload of "${input.type}" is invalid: ${parsed.error.message}`);
  }
  const data = JSON.stringify(parsed.data);
  const bytes = Buffer.byteLength(data);
  if (bytes > MAX_EVENT_PAYLOAD_BYTES) {
    throw new EventEmitError(
      `Payload of "${input.type}" is ${String(bytes)} bytes; send a reduced payload with data.truncated and data.fetch (BR-F04-82).`,
    );
  }

  // The counter row is locked until this transaction ends, so two events on one subject get
  // subject_sequence in commit order (8.8).
  const counter = await db.execute<{ last_sequence: string }>(sql`
    insert into event_subject_counter (environment_id, subject_id, last_sequence)
    values (${scope.environmentId}::uuid, ${input.subject.id}::uuid, 1)
    on conflict (environment_id, subject_id)
    do update set last_sequence = event_subject_counter.last_sequence + 1
    returning last_sequence`);
  const subjectSequence = Number(counter.rows[0]?.last_sequence);

  const inserted = await db.execute<{ id: string }>(sql`
    insert into domain_event
      (organization_id, environment_id, type, schema_version, occurred_at, actor_type, actor_id,
       actor_via, subject_type, subject_id, subject_sequence, channel_id, data, changes,
       correlation_id, causation_id, is_test, payload_bytes, id)
    values
      (${scope.organizationId}::uuid, ${scope.environmentId}::uuid, ${input.type},
       ${definition.schemaVersion}, ${input.occurredAt ?? new Date()}, ${input.actor.type},
       ${input.actor.id}::uuid, ${input.actorVia === undefined ? null : JSON.stringify(input.actorVia)}::jsonb,
       ${subjectType}, ${input.subject.id}::uuid, ${subjectSequence}, ${input.channelId ?? null}::uuid,
       ${data}::jsonb, ${input.changes === undefined ? null : JSON.stringify(input.changes)}::jsonb,
       ${input.correlationId ?? null}, ${input.causationId ?? null}::uuid, ${input.isTest ?? false},
       ${bytes}, ${newId()}::uuid)
    returning id`);
  const id = inserted.rows[0]?.id;
  if (!id) throw new EventEmitError('The event was not written.');
  return { id, subjectSequence };
}
