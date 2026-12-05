import { eventRegistry, toEventTypeRow, type EventRegistry } from '@commerce/contracts';
import { db, runCrossEnv, sql } from '@commerce/db';

/**
 * Seeds `event_type_definition` from the code declarations at deploy (F04 §5.19: code is the
 * source of truth, the table is the queryable projection). Re-running it updates the rows;
 * `status` and the deprecation columns belong to the table and are left alone.
 */
export function seedEventTypes(registry: EventRegistry = eventRegistry): Promise<number> {
  return runCrossEnv('event_type_seed', async () => {
    let count = 0;
    for (const definition of registry.list()) {
      const row = toEventTypeRow(definition);
      await db.execute(sql`
        insert into event_type_definition
          (type, schema_version, emitter_module, subject_type, description, json_schema,
           sample_payload, required_permission, contains_pii, is_webhook_subscribable,
           is_channel_scoped, introduced_in_api_version)
        values
          (${row.type}, ${row.schemaVersion}, ${row.emitterModule}, ${row.subjectType},
           ${row.description}, ${JSON.stringify(row.jsonSchema)}::jsonb,
           ${JSON.stringify(row.samplePayload)}::jsonb, ${row.requiredPermission},
           ${row.containsPii}, ${row.isWebhookSubscribable}, ${row.isChannelScoped},
           ${row.introducedInApiVersion})
        on conflict (type, schema_version) do update
           set emitter_module = excluded.emitter_module,
               subject_type = excluded.subject_type,
               description = excluded.description,
               json_schema = excluded.json_schema,
               sample_payload = excluded.sample_payload,
               required_permission = excluded.required_permission,
               contains_pii = excluded.contains_pii,
               is_webhook_subscribable = excluded.is_webhook_subscribable,
               is_channel_scoped = excluded.is_channel_scoped,
               updated_at = now()`);
      count += 1;
    }
    return count;
  });
}
