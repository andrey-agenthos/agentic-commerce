import {
  ApiError,
  MAX_EVENT_DEFINITIONS,
  assertExpectedVersion,
  automationError,
  resolveList,
  type eventDefinitionBlock,
  type eventDefinitionCreate,
  type eventDefinitionGet,
  type eventDefinitionList,
  type eventDefinitionUnblock,
  type eventDefinitionUpdate,
  type eventDefinitionValidate,
} from '@commerce/contracts';
import { db, eq, inArray, schema, sql } from '@commerce/db';
import { environmentOf, invalid, writeAudit } from '../attributes/support.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { inOrder, likeTerm, pageIds } from './list.js';
import type { AutomationDependencies } from './ports.js';
import { presentEvent } from './present.js';
import { ensureSettings, findEventDefinition } from './store.js';
import {
  checkEventProperties,
  isPropertyCheckClean,
  normalizePropertiesSchema,
  type PropertyCheck,
} from './validation.js';

// F19 §5.6 event schema registry (slice F19.1).

type Row = schema.EventDefinitionRow;

const CUSTOM_NAME = /^[a-z][a-z0-9_]{0,63}$/;

export type SchemaOutcome = PropertyCheck & {
  valid: boolean;
  outcome: 'accepted' | 'warning' | 'rejected';
};

/** §8.2.1: how ingestion treats `properties` under the definition's enforcement. */
export function evaluateEventSchema(
  definition: Pick<Row, 'properties_schema' | 'enforcement'>,
  properties: Record<string, unknown>,
): SchemaOutcome {
  const check = checkEventProperties(
    normalizePropertiesSchema(definition.properties_schema),
    properties,
  );
  const valid = isPropertyCheckClean(check);
  const outcome = valid
    ? 'accepted'
    : definition.enforcement === 'reject'
      ? 'rejected'
      : definition.enforcement === 'warn'
        ? 'warning'
        : 'accepted';
  return { ...check, valid, outcome };
}

/** AC-F19-05: the ingestion guard; `enforcement = reject` turns a mismatch into TRACK_SCHEMA_MISMATCH. */
export function enforceEventSchema(
  definition: Pick<Row, 'properties_schema' | 'enforcement'>,
  properties: Record<string, unknown>,
): SchemaOutcome {
  const result = evaluateEventSchema(definition, properties);
  if (result.outcome === 'rejected') {
    throw automationError('TRACK_SCHEMA_MISMATCH', 'properties', {
      missing: result.missing,
      mismatched: result.mismatched,
      unknown: result.unknown,
    });
  }
  return result;
}

export function eventHandlers(deps: AutomationDependencies) {
  async function audit(
    context: OperationContext,
    operation: string,
    action: 'create' | 'update',
    before: Row | null,
    after: Row,
  ) {
    await writeAudit(deps.audit, context, {
      operation,
      action,
      resource: { type: 'event_definition', id: after.id, display: after.name },
      before,
      after,
    });
  }

  async function setStatus(
    context: OperationContext,
    ref: string,
    status: 'active' | 'blocked',
    operation: string,
  ) {
    const environment = environmentOf(context);
    const before = await findEventDefinition(environment.id, ref, { lock: true });
    if (before.status === status) return presentEvent(before);
    if (status === 'active' && before.status !== 'blocked') return presentEvent(before);
    const [row] = await db
      .update(schema.eventDefinition)
      .set({
        status,
        version: sql`${schema.eventDefinition.version} + 1`,
        updated_by_type: context.principal.actor.type,
        updated_by_id: context.principal.actor.id,
      })
      .where(eq(schema.eventDefinition.id, before.id))
      .returning();
    if (!row) throw new ApiError({ code: 'INTERNAL' });
    await audit(context, operation, 'update', before, row);
    return presentEvent(row);
  }

  return {
    list: (async (input, context) => {
      const environment = environmentOf(context);
      await ensureSettings(environment.id);
      const list = resolveList(input, {
        sortable: ['name', 'display_name', 'last_seen_at', 'volume_30d', 'created_at'],
        defaultSort: [{ field: 'name', direction: 'asc' }],
      });
      const where = sql.join(
        [
          input.kind ? sql`kind = ${input.kind}` : sql`true`,
          input.status ? sql`status = ${input.status}` : sql`true`,
          list.search
            ? sql`(name ilike ${likeTerm(list.search)} or display_name ilike ${likeTerm(list.search)})`
            : sql`true`,
        ],
        sql` and `,
      );
      const page = await pageIds(context, {
        op: 'event_definition.list',
        table: sql`event_definition`,
        list,
        columns: {
          id: sql`id`,
          name: sql`name`,
          display_name: sql`lower(display_name)`,
          last_seen_at: sql`last_seen_at`,
          volume_30d: sql`volume_30d`,
          created_at: sql`created_at`,
        },
        where,
        filter: [input.kind ?? null, input.status ?? null],
      });
      const rows = page.ids.length
        ? await db
            .select()
            .from(schema.eventDefinition)
            .where(inArray(schema.eventDefinition.id, page.ids))
        : [];
      return { items: inOrder(page.ids, rows).map(presentEvent), page_info: page.page_info };
    }) satisfies OperationHandler<typeof eventDefinitionList>,

    get: (async (input, context) => {
      const environment = environmentOf(context);
      await ensureSettings(environment.id);
      return presentEvent(await findEventDefinition(environment.id, input.id));
    }) satisfies OperationHandler<typeof eventDefinitionGet>,

    create: (async (input, context) => {
      const environment = environmentOf(context);
      await ensureSettings(environment.id);
      // BR-F19-08: names with a dot belong to the projected domain events.
      if (input.name.includes('.')) throw automationError('TRACK_RESERVED_NAME', 'name');
      if (!CUSTOM_NAME.test(input.name)) throw invalid('name', 'pattern');
      const counted = await db.execute<{ count: number }>(
        sql`select count(*)::int as count from event_definition`,
      );
      if ((counted.rows[0]?.count ?? 0) >= MAX_EVENT_DEFINITIONS) {
        throw automationError('TRACK_EVENT_LIMIT', undefined, { limit: MAX_EVENT_DEFINITIONS });
      }
      const [row] = await db
        .insert(schema.eventDefinition)
        .values({
          environment_id: environment.id,
          name: input.name,
          kind: 'custom',
          display_name: input.display_name.trim(),
          description: input.description ?? null,
          properties_schema: input.properties_schema ?? {
            properties: {},
            additional_properties: true,
          },
          enforcement: input.enforcement ?? 'warn',
          allowed_sources: input.allowed_sources ?? ['storefront', 'server'],
          created_by_type: context.principal.actor.type,
          created_by_id: context.principal.actor.id,
        })
        .onConflictDoNothing()
        .returning();
      if (!row) throw new ApiError({ code: 'UNIQUE', field: 'name' });
      await audit(context, 'event_definition.create', 'create', null, row);
      return presentEvent(row);
    }) satisfies OperationHandler<typeof eventDefinitionCreate>,

    update: (async (input, context) => {
      const environment = environmentOf(context);
      const before = await findEventDefinition(environment.id, input.id, { lock: true });
      assertExpectedVersion(before.version, input.expected_version);
      if (before.is_system && input.properties_schema !== undefined) {
        throw invalid('properties_schema', 'system_schema_fixed');
      }
      const [row] = await db
        .update(schema.eventDefinition)
        .set({
          ...(input.display_name !== undefined && { display_name: input.display_name.trim() }),
          ...(input.description !== undefined && { description: input.description }),
          ...(input.properties_schema !== undefined && {
            properties_schema: input.properties_schema,
          }),
          ...(input.enforcement !== undefined && { enforcement: input.enforcement }),
          ...(input.allowed_sources !== undefined && { allowed_sources: input.allowed_sources }),
          ...(input.status === 'active' && before.status === 'inferred' && { status: 'active' }),
          version: sql`${schema.eventDefinition.version} + 1`,
          updated_by_type: context.principal.actor.type,
          updated_by_id: context.principal.actor.id,
        })
        .where(eq(schema.eventDefinition.id, before.id))
        .returning();
      if (!row) throw new ApiError({ code: 'INTERNAL' });
      await audit(context, 'event_definition.update', 'update', before, row);
      return presentEvent(row);
    }) satisfies OperationHandler<typeof eventDefinitionUpdate>,

    block: (async (input, context) =>
      setStatus(context, input.id, 'blocked', 'event_definition.block')) satisfies OperationHandler<
      typeof eventDefinitionBlock
    >,

    unblock: (async (input, context) =>
      setStatus(
        context,
        input.id,
        'active',
        'event_definition.unblock',
      )) satisfies OperationHandler<typeof eventDefinitionUnblock>,

    validate: (async (input, context) => {
      const environment = environmentOf(context);
      await ensureSettings(environment.id);
      const row = await findEventDefinition(environment.id, input.id);
      const result = evaluateEventSchema(row, input.properties);
      return {
        valid: result.valid,
        outcome: result.outcome,
        missing: result.missing,
        mismatched: result.mismatched,
        unknown: result.unknown,
      };
    }) satisfies OperationHandler<typeof eventDefinitionValidate>,
  };
}
