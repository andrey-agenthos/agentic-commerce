import { ApiError, decodePublicId, encodePublicId } from '@commerce/contracts';
import { and, db, eq, schema, sql } from '@commerce/db';
import { emitEvent } from '@commerce/events';
import type { EventActorType, AttributeValue, ErrorItem } from '@commerce/contracts';
import type { AuditWriter } from '../audit/ports.js';
import type { OperationContext } from '../gateway/handlers.js';
import { presentValue } from './present.js';

type AttributeRow = schema.AttributeRow;
type ValueRow = schema.AttributeValueRow;

export function environmentOf(context: OperationContext) {
  if (!context.environment) throw new ApiError({ code: 'ENVIRONMENT_REQUIRED' });
  return context.environment;
}

export const notFound = (field?: string) =>
  new ApiError({ code: 'NOT_FOUND', ...(field === undefined ? {} : { field }) });

export const invalid = (field: string, reason: string, details: Record<string, unknown> = {}) =>
  new ApiError({ code: 'INVALID', field, details: { reason, ...details } });

// ---------------------------------------------------------------------------------------------
// Lookups: `atr_…` | `slug:<slug>` | `ext:<external_reference>`

async function selectAttribute(
  environmentId: string,
  where: ReturnType<typeof sql>,
  lock: boolean,
): Promise<AttributeRow | undefined> {
  const query = db
    .select()
    .from(schema.attribute)
    .where(and(eq(schema.attribute.environment_id, environmentId), where))
    .limit(1);
  const rows = await (lock ? query.for('update') : query);
  return rows[0];
}

export async function findAttribute(
  environmentId: string,
  ref: string,
  options: { lock?: boolean; field?: string } = {},
): Promise<AttributeRow> {
  const lock = options.lock ?? false;
  let row: AttributeRow | undefined;
  if (ref.startsWith('slug:')) {
    const slug = ref.slice('slug:'.length);
    row = await selectAttribute(environmentId, sql`${schema.attribute.slug} = ${slug}`, lock);
    // An old slug still resolves (D7); a current slug always wins.
    row ??= await selectAttribute(
      environmentId,
      sql`${slug} = ANY(${schema.attribute.previous_slugs})`,
      lock,
    );
  } else if (ref.startsWith('ext:')) {
    const external = ref.slice('ext:'.length);
    row = await selectAttribute(
      environmentId,
      sql`${schema.attribute.external_reference} = ${external}`,
      lock,
    );
  } else {
    const id = decodePublicId('atr', ref);
    if (id) row = await selectAttribute(environmentId, sql`${schema.attribute.id} = ${id}`, lock);
  }
  if (!row) throw notFound(options.field);
  return row;
}

export async function findValue(
  environmentId: string,
  attribute: AttributeRow,
  ref: string,
  options: { lock?: boolean; field?: string } = {},
): Promise<ValueRow> {
  const lock = options.lock ?? false;
  const select = async (where: ReturnType<typeof sql>) => {
    const query = db
      .select()
      .from(schema.attributeValue)
      .where(
        and(
          eq(schema.attributeValue.environment_id, environmentId),
          eq(schema.attributeValue.attribute_id, attribute.id),
          where,
        ),
      )
      .limit(1);
    return (await (lock ? query.for('update') : query))[0];
  };
  let row: ValueRow | undefined;
  if (ref.startsWith('slug:')) {
    const slug = ref.slice('slug:'.length);
    row = await select(sql`${schema.attributeValue.slug} = ${slug}`);
    row ??= await select(sql`${slug} = ANY(${schema.attributeValue.previous_slugs})`);
  } else if (ref.startsWith('ext:')) {
    row = await select(sql`${schema.attributeValue.external_reference} = ${ref.slice(4)}`);
  } else {
    const id = decodePublicId('atv', ref);
    if (id) row = await select(sql`${schema.attributeValue.id} = ${id}`);
  }
  if (!row) throw notFound(options.field);
  return row;
}

/** A value addressed by its own id, which carries its attribute; `slug:`/`ext:` need `attributeRef`. */
export async function findValueWithAttribute(
  environmentId: string,
  ref: string,
  attributeRef: string | undefined,
  options: { lock?: boolean } = {},
): Promise<{ attribute: AttributeRow; value: ValueRow }> {
  if (attributeRef !== undefined) {
    const attribute = await findAttribute(environmentId, attributeRef, {
      field: 'attribute',
      ...(options.lock ? { lock: true } : {}),
    });
    return { attribute, value: await findValue(environmentId, attribute, ref, { field: 'id' }) };
  }
  const id = decodePublicId('atv', ref);
  if (!id) {
    throw invalid('attribute', 'required_for_reference');
  }
  const found = await db
    .select({ attribute_id: schema.attributeValue.attribute_id })
    .from(schema.attributeValue)
    .where(
      and(
        eq(schema.attributeValue.environment_id, environmentId),
        eq(schema.attributeValue.id, id),
      ),
    )
    .limit(1);
  const attributeId = found[0]?.attribute_id;
  if (!attributeId) throw notFound('id');
  const attribute = await findAttribute(environmentId, encodePublicId('atr', attributeId), {
    ...(options.lock ? { lock: true } : {}),
  });
  return { attribute, value: await findValue(environmentId, attribute, ref, { lock: true }) };
}

// ---------------------------------------------------------------------------------------------
// Permissions (BR-F06-42)

/** The customer-type family is configured with `customers:configure` instead of `attributes:write`. */
export function assertFamilyPermission(
  context: OperationContext,
  attributeType: schema.AttributeType,
): void {
  if (attributeType !== 'customer_type') return;
  if (!context.principal.permissions.has('customers:configure')) {
    throw new ApiError({
      code: 'PERMISSION_DENIED',
      details: { required: ['customers:configure'] },
    });
  }
}

// ---------------------------------------------------------------------------------------------
// Audit and events

const SKIP_AUDIT = new Set(['private_metadata']);

/** Scalar columns of a row for the audit diff (no private metadata). */
export function auditColumns(row: object): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    if (SKIP_AUDIT.has(key)) continue;
    out[key] = value instanceof Date ? value.toISOString() : value;
  }
  return out;
}

export type AuditInput = {
  operation: string;
  action: 'create' | 'update' | 'delete' | 'execute';
  resource: { type: string; id: string; display?: string; parent?: { type: string; id: string } };
  before?: object | null;
  after?: object | null;
  context?: Record<string, unknown>;
};

export async function writeAudit(
  writer: AuditWriter,
  context: OperationContext,
  input: AuditInput,
): Promise<void> {
  const environment = environmentOf(context);
  const actor = context.principal.actor;
  await writer.write({
    operation: input.operation,
    action: input.action,
    organizationId: environment.organizationId,
    storeId: environment.storeId,
    environmentId: environment.id,
    resource: input.resource,
    actor: { type: actor.type, id: actor.id },
    ...(input.before === undefined
      ? {}
      : { before: input.before ? auditColumns(input.before) : null }),
    ...(input.after === undefined ? {} : { after: input.after ? auditColumns(input.after) : null }),
    ...(input.context ? { context: input.context } : {}),
    requestId: context.requestId,
    ip: context.request.ip,
    userAgent: context.request.userAgent,
    ...(context.via ? { via: context.via } : {}),
  });
}

/** What an event needs of its cause: a request, or a consumer acting as the system. */
export type EventContext = {
  requestId: string;
  principal: { actor: { type: string; id: string | null } };
  via?: Record<string, unknown> | undefined;
};

export function actorOf(context: EventContext): { type: EventActorType; id: string | null } {
  return {
    type: context.principal.actor.type as EventActorType,
    id: context.principal.actor.id,
  };
}

export async function emit(
  context: EventContext,
  type: string,
  subjectId: string,
  data: unknown,
  changes?: Record<string, [unknown, unknown]>,
): Promise<void> {
  await emitEvent({
    type,
    subject: { id: subjectId },
    data,
    ...(changes && Object.keys(changes).length > 0 ? { changes } : {}),
    actor: actorOf(context),
    ...(context.via ? { actorVia: context.via } : {}),
    correlationId: context.requestId,
  });
}

/** `{ field: [old, new] }` of the scalar fields whose value differs (01 §9.1). */
export function diffFields(
  before: object,
  after: object,
  fields: readonly string[],
): Record<string, [unknown, unknown]> {
  const out: Record<string, [unknown, unknown]> = {};
  const a = before as Record<string, unknown>;
  const b = after as Record<string, unknown>;
  for (const field of fields) {
    if (JSON.stringify(a[field] ?? null) !== JSON.stringify(b[field] ?? null)) {
      out[field] = [a[field] ?? null, b[field] ?? null];
    }
  }
  return out;
}

/** A copy of `source` without `keys`. */
export function omit<T extends object, K extends keyof T>(
  source: T,
  ...keys: readonly K[]
): Omit<T, K> {
  const drop = new Set<PropertyKey>(keys);
  return Object.fromEntries(Object.entries(source).filter(([key]) => !drop.has(key))) as Omit<T, K>;
}

/** The value as an event payload: the admin shape without `private_metadata`. */
export function valueEventData(row: ValueRow): Omit<AttributeValue, 'private_metadata'> {
  return omit(presentValue(row), 'private_metadata');
}

// ---------------------------------------------------------------------------------------------
// Bulk operations

export type BulkItemResult<T> = { index: number; item?: T; errors: ErrorItem[] };

/**
 * Runs `fn` per item in its own savepoint. `reject_failed_rows` collects each ApiError into the
 * result; `reject_everything` rethrows the first so the whole call rolls back.
 */
export async function runBulk<In, Out>(
  items: readonly In[],
  policy: 'reject_everything' | 'reject_failed_rows',
  fn: (item: In, index: number) => Promise<Out>,
): Promise<{ results: BulkItemResult<Out>[] }> {
  const results: BulkItemResult<Out>[] = [];
  for (const [index, item] of items.entries()) {
    try {
      const out = await db.transaction(() => fn(item, index));
      results.push({ index, item: out, errors: [] });
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      if (policy === 'reject_everything') {
        throw new ApiError(
          error.items.map((entry) => ({
            code: entry.code,
            message: entry.message,
            messageKey: entry.message_key,
            field: `items[${String(index)}]${entry.field ? `.${entry.field}` : ''}`,
            ...(entry.details ? { details: entry.details } : {}),
          })),
          { status: error.status },
        );
      }
      results.push({ index, errors: [...error.items] });
    }
  }
  return { results };
}
