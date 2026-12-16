import {
  ApiError,
  MAX_ATTRIBUTE_DEFINITIONS,
  RESERVED_ATTRIBUTE_KEYS,
  assertExpectedVersion,
  automationError,
  resolveList,
  type attributeDefinitionArchive,
  type attributeDefinitionCreate,
  type attributeDefinitionGet,
  type attributeDefinitionList,
  type attributeDefinitionUpdate,
} from '@commerce/contracts';
import { db, eq, inArray, schema, sql } from '@commerce/db';
import { environmentOf, invalid, writeAudit } from '../attributes/support.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { likeTerm, inOrder, pageIds } from './list.js';
import type { AutomationDependencies } from './ports.js';
import { presentAttribute } from './present.js';
import { ensureSettings, findAttributeDefinition, isTypeLocked } from './store.js';
import { attributeValueProblem } from './validation.js';

// F19 §5.5 / §9 profile attribute definitions (slice F19.1). Addressed by `key`.

type Row = schema.CustomerAttributeDefinitionRow;

const RESERVED = new Set<string>(RESERVED_ATTRIBUTE_KEYS);

function checkEnumOptions(
  dataType: Row['data_type'],
  options: { value: string; label: string }[] | null | undefined,
): void {
  if (dataType !== 'enum') return;
  if (!options || options.length === 0) throw invalid('enum_options', 'required_for_enum');
  const values = new Set(options.map((option) => option.value));
  if (values.size !== options.length) throw invalid('enum_options', 'duplicate_value');
}

function checkDefault(definition: Pick<Row, 'data_type' | 'enum_options'>, value: unknown): void {
  if (value === undefined || value === null) return;
  const problem = attributeValueProblem(definition, value);
  if (problem)
    throw automationError('ATTRIBUTE_TYPE_MISMATCH', 'default_value', { reason: problem });
}

async function activeCount(): Promise<number> {
  const found = await db.execute<{ count: number }>(sql`
    select count(*)::int as count from customer_attribute_definition where status <> 'archived'`);
  return found.rows[0]?.count ?? 0;
}

export function attributeHandlers(deps: AutomationDependencies) {
  async function present(row: Row) {
    return presentAttribute(row, await isTypeLocked(row));
  }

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
      resource: { type: 'customer_attribute_definition', id: after.id, display: after.key },
      before,
      after,
    });
  }

  return {
    list: (async (input, context) => {
      const environment = environmentOf(context);
      await ensureSettings(environment.id);
      const list = resolveList(input, {
        sortable: ['sort', 'key', 'label', 'created_at'],
        defaultSort: [
          { field: 'sort', direction: 'asc' },
          { field: 'key', direction: 'asc' },
        ],
      });
      const where = sql.join(
        [
          input.status ? sql`status = ${input.status}` : sql`true`,
          input.data_type ? sql`data_type = ${input.data_type}` : sql`true`,
          list.search
            ? sql`(key ilike ${likeTerm(list.search)} or label ilike ${likeTerm(list.search)})`
            : sql`true`,
        ],
        sql` and `,
      );
      const page = await pageIds(context, {
        op: 'attribute_definition.list',
        table: sql`customer_attribute_definition`,
        list,
        columns: {
          id: sql`id`,
          sort: sql`sort`,
          key: sql`key`,
          label: sql`lower(label)`,
          created_at: sql`created_at`,
        },
        where,
        filter: [input.status ?? null, input.data_type ?? null],
      });
      const rows = page.ids.length
        ? await db
            .select()
            .from(schema.customerAttributeDefinition)
            .where(inArray(schema.customerAttributeDefinition.id, page.ids))
        : [];
      const items = [];
      for (const row of inOrder(page.ids, rows)) items.push(await present(row));
      return { items, page_info: page.page_info };
    }) satisfies OperationHandler<typeof attributeDefinitionList>,

    get: (async (input, context) => {
      const environment = environmentOf(context);
      return present(await findAttributeDefinition(environment.id, input.key));
    }) satisfies OperationHandler<typeof attributeDefinitionGet>,

    create: (async (input, context) => {
      const environment = environmentOf(context);
      await ensureSettings(environment.id);
      if (RESERVED.has(input.key)) throw invalid('key', 'reserved', { key: input.key });
      checkEnumOptions(input.data_type, input.enum_options);
      const shape = { data_type: input.data_type, enum_options: input.enum_options ?? null };
      checkDefault(shape, input.default_value);
      if ((await activeCount()) >= MAX_ATTRIBUTE_DEFINITIONS) {
        throw automationError('ATTRIBUTE_LIMIT', undefined, { limit: MAX_ATTRIBUTE_DEFINITIONS });
      }
      const [row] = await db
        .insert(schema.customerAttributeDefinition)
        .values({
          environment_id: environment.id,
          key: input.key,
          label: input.label.trim(),
          description: input.description ?? null,
          data_type: input.data_type,
          enum_options: input.data_type === 'enum' ? (input.enum_options ?? null) : null,
          is_pii: input.is_pii ?? false,
          is_writable_from_storefront: input.is_writable_from_storefront ?? false,
          is_writable_by_customer: input.is_writable_by_customer ?? false,
          default_value: input.default_value ?? null,
          sort: input.sort ?? 0,
          created_by_type: context.principal.actor.type,
          created_by_id: context.principal.actor.id,
        })
        .onConflictDoNothing()
        .returning();
      if (!row) throw new ApiError({ code: 'UNIQUE', field: 'key' });
      await audit(context, 'attribute_definition.create', 'create', null, row);
      return presentAttribute(row, false);
    }) satisfies OperationHandler<typeof attributeDefinitionCreate>,

    update: (async (input, context) => {
      const environment = environmentOf(context);
      const before = await findAttributeDefinition(environment.id, input.key, { lock: true });
      assertExpectedVersion(before.version, input.expected_version);
      const dataType = input.data_type ?? before.data_type;
      if (dataType !== before.data_type && (await isTypeLocked(before))) {
        // BR-F19-06: archive and create a new key instead.
        throw invalid('data_type', 'type_locked');
      }
      const enumOptions =
        dataType === 'enum'
          ? input.enum_options === undefined
            ? before.enum_options
            : input.enum_options
          : null;
      checkEnumOptions(dataType, enumOptions);
      const shape = { data_type: dataType, enum_options: enumOptions };
      const defaultValue =
        input.default_value === undefined ? before.default_value : input.default_value;
      checkDefault(shape, defaultValue);
      if (
        input.status === 'active' &&
        before.status === 'archived' &&
        (await activeCount()) >= MAX_ATTRIBUTE_DEFINITIONS
      ) {
        throw automationError('ATTRIBUTE_LIMIT', undefined, { limit: MAX_ATTRIBUTE_DEFINITIONS });
      }
      const [row] = await db
        .update(schema.customerAttributeDefinition)
        .set({
          ...(input.label !== undefined && { label: input.label.trim() }),
          ...(input.description !== undefined && { description: input.description }),
          data_type: dataType,
          enum_options: enumOptions,
          ...(input.is_pii !== undefined && { is_pii: input.is_pii }),
          ...(input.is_writable_from_storefront !== undefined && {
            is_writable_from_storefront: input.is_writable_from_storefront,
          }),
          ...(input.is_writable_by_customer !== undefined && {
            is_writable_by_customer: input.is_writable_by_customer,
          }),
          default_value: defaultValue ?? null,
          ...(input.sort !== undefined && { sort: input.sort }),
          ...(input.status !== undefined && { status: input.status }),
          version: sql`${schema.customerAttributeDefinition.version} + 1`,
          updated_by_type: context.principal.actor.type,
          updated_by_id: context.principal.actor.id,
        })
        .where(eq(schema.customerAttributeDefinition.id, before.id))
        .returning();
      if (!row) throw new ApiError({ code: 'INTERNAL' });
      await audit(context, 'attribute_definition.update', 'update', before, row);
      return present(row);
    }) satisfies OperationHandler<typeof attributeDefinitionUpdate>,

    archive: (async (input, context) => {
      const environment = environmentOf(context);
      const before = await findAttributeDefinition(environment.id, input.key, { lock: true });
      if (before.status === 'archived') return present(before);
      const [row] = await db
        .update(schema.customerAttributeDefinition)
        .set({
          status: 'archived',
          version: sql`${schema.customerAttributeDefinition.version} + 1`,
          updated_by_type: context.principal.actor.type,
          updated_by_id: context.principal.actor.id,
        })
        .where(eq(schema.customerAttributeDefinition.id, before.id))
        .returning();
      if (!row) throw new ApiError({ code: 'INTERNAL' });
      await audit(context, 'attribute_definition.archive', 'update', before, row);
      return present(row);
    }) satisfies OperationHandler<typeof attributeDefinitionArchive>,
  };
}
