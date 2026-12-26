import {
  ApiError,
  attributeError,
  attributeGet,
  attributeGroupList,
  decodePublicId,
  encodePublicId,
  PAGE_TYPE_ATTRIBUTE_LIMITS,
  PAGE_TYPE_ROLE_VALUES,
  type Operation,
  type PageTypeAttribute,
} from '@commerce/contracts';
import { asc, db, eq, inArray, schema, sql } from '@commerce/db';
import type { z } from 'zod';
import { invalid, notFound } from '../attributes/support.js';
import type { OperationContext, OperationHandlers } from '../gateway/handlers.js';
import { parseInput } from '../gateway/invoke.js';

// F21 §5.2 `page_type_attribute` (slice F21.2): the attributes of a page type. The attributes
// themselves are F06's; they are read through `attribute.get` and `attribute_group.list`.

type Row = schema.PageTypeAttributeRow;

export type AssignItem = {
  attribute_id: string;
  attribute_group_id?: string | null | undefined;
  sort?: number | undefined;
  is_required?: boolean | null | undefined;
  is_filterable?: boolean | undefined;
  is_list_column?: boolean | undefined;
};

/** What F21 needs to know of an F06 attribute. */
export type AttributeInfo = {
  /** Raw uuid. */
  id: string;
  slug: string;
  attribute_type: string;
  input_type: string;
};

/** Groups a page type attribute may sit in (F06 §5.3 `applies_to`). */
const PAGE_GROUPS = new Set(['page_type', 'both', 'any']);
const ROLES = new Set<string>(PAGE_TYPE_ROLE_VALUES);
/** Group ids per call of `attribute_group.list`. */
const GROUP_BATCH = 100;

async function call<O extends Operation>(
  handlers: OperationHandlers,
  operation: O,
  input: z.input<O['input']>,
  context: OperationContext,
): Promise<z.output<O['output']>> {
  const handler = handlers.get(operation.name);
  if (!handler) throw new ApiError({ code: 'SERVICE_UNAVAILABLE' });
  const parsed: unknown = parseInput(operation.input, input);
  return (await handler(parsed as never, { ...context, operation: operation.name })) as z.output<
    O['output']
  >;
}

/** Owner calls of F21 into F06 and its own page type create. */
export class AttributeReader {
  constructor(private readonly handlers: OperationHandlers) {}

  /** `atr_…` or `slug:<slug>`; undefined when no such attribute exists. */
  async find(ref: string, context: OperationContext): Promise<AttributeInfo | undefined> {
    try {
      const found = await call(this.handlers, attributeGet, { id: ref }, context);
      const id = decodePublicId('atr', found.id);
      if (!id) return undefined;
      return {
        id,
        slug: found.slug,
        attribute_type: found.attribute_type,
        input_type: found.input_type,
      };
    } catch (error) {
      if (error instanceof ApiError && error.items.some((item) => item.code === 'NOT_FOUND')) {
        return undefined;
      }
      throw error;
    }
  }

  /** BR-F21-01: the attribute exists and is a page_type attribute. */
  async pageAttribute(ref: string, field: string, context: OperationContext) {
    const found = await this.find(ref, context);
    if (!found) throw notFound(field);
    if (found.attribute_type !== 'page_type') {
      throw attributeError('ATTRIBUTE_TYPE_MISMATCH', field, {
        attribute_type: found.attribute_type,
      });
    }
    return found;
  }

  /** `atg_…` ids → raw uuid; each exists and applies to page types. */
  async groups(
    refs: readonly { ref: string; field: string }[],
    context: OperationContext,
  ): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    const unique = [...new Set(refs.map((item) => item.ref))];
    const found = new Map<string, string>();
    for (let start = 0; start < unique.length; start += GROUP_BATCH) {
      const chunk = unique.slice(start, start + GROUP_BATCH);
      const page = await call(
        this.handlers,
        attributeGroupList,
        { filter: { id: { in: chunk } }, first: GROUP_BATCH },
        context,
      );
      for (const group of page.items) found.set(group.id, group.applies_to);
    }
    for (const { ref, field } of refs) {
      const appliesTo = found.get(ref);
      const id = decodePublicId('atg', ref);
      if (appliesTo === undefined || !id) throw notFound(field);
      if (!PAGE_GROUPS.has(appliesTo)) throw invalid(field, 'group_not_for_page_types');
      out.set(ref, id);
    }
    return out;
  }
}

export const atr = (id: string) => encodePublicId('atr', id);

export async function assignedRows(pageTypeIds: readonly string[]): Promise<Map<string, Row[]>> {
  const out = new Map<string, Row[]>();
  if (pageTypeIds.length === 0) return out;
  const rows = await db
    .select()
    .from(schema.pageTypeAttribute)
    .where(inArray(schema.pageTypeAttribute.page_type_id, [...pageTypeIds]))
    .orderBy(asc(schema.pageTypeAttribute.sort), asc(schema.pageTypeAttribute.created_at));
  for (const row of rows) {
    const list = out.get(row.page_type_id) ?? [];
    list.push(row);
    out.set(row.page_type_id, list);
  }
  return out;
}

export const presentAssignment = (row: Row): PageTypeAttribute => ({
  attribute_id: atr(row.attribute_id),
  attribute_group_id: row.attribute_group_id ? encodePublicId('atg', row.attribute_group_id) : null,
  sort: row.sort,
  is_required: row.is_required,
  is_filterable: row.is_filterable,
  is_list_column: row.is_list_column,
});

/** The stored role map (raw ids) as the API shows it: only roles of assigned attributes. */
export function presentRoles(
  map: Record<string, string>,
  rows: readonly Row[],
): Record<string, string> {
  const assigned = new Set(rows.map((row) => row.attribute_id));
  const out: Record<string, string> = {};
  for (const [role, id] of Object.entries(map)) {
    if (ROLES.has(role) && assigned.has(id)) out[role] = atr(id);
  }
  return out;
}

/** §5.2 limits over the merged set of a type. */
export function checkLimits(
  rows: readonly Pick<Row, 'is_filterable' | 'is_list_column'>[],
): ApiError | undefined {
  const tooMany = (field: string, limit: number) =>
    new ApiError({ code: 'TOO_MANY_ITEMS', field, details: { limit } });
  if (rows.length > PAGE_TYPE_ATTRIBUTE_LIMITS.attributes) {
    return tooMany('items', PAGE_TYPE_ATTRIBUTE_LIMITS.attributes);
  }
  if (rows.filter((row) => row.is_filterable).length > PAGE_TYPE_ATTRIBUTE_LIMITS.filterable) {
    return tooMany('is_filterable', PAGE_TYPE_ATTRIBUTE_LIMITS.filterable);
  }
  if (rows.filter((row) => row.is_list_column).length > PAGE_TYPE_ATTRIBUTE_LIMITS.list_columns) {
    return tooMany('is_list_column', PAGE_TYPE_ATTRIBUTE_LIMITS.list_columns);
  }
  return undefined;
}

/**
 * Adds or updates assignments of one type (BR-F21-01, §5.2 limits). New ones without `sort` go
 * to the end in input order. Returns whether anything changed.
 */
export async function assign(
  reader: AttributeReader,
  context: OperationContext,
  pageType: { id: string; environment_id: string },
  items: readonly AssignItem[],
  field = 'items',
): Promise<boolean> {
  const resolved: { item: AssignItem; attribute: AttributeInfo }[] = [];
  const seen = new Set<string>();
  for (const [index, item] of items.entries()) {
    const at = `${field}[${String(index)}].attribute_id`;
    const attribute = await reader.pageAttribute(item.attribute_id, at, context);
    if (seen.has(attribute.id)) throw invalid(at, 'duplicate');
    seen.add(attribute.id);
    resolved.push({ item, attribute });
  }
  const groupRefs = items.flatMap((item, index) =>
    item.attribute_group_id
      ? [{ ref: item.attribute_group_id, field: `${field}[${String(index)}].attribute_group_id` }]
      : [],
  );
  const groups: Map<string, string> =
    groupRefs.length > 0 ? await reader.groups(groupRefs, context) : new Map<string, string>();

  const current = (await assignedRows([pageType.id])).get(pageType.id) ?? [];
  const byAttribute = new Map(current.map((row) => [row.attribute_id, { ...row }]));
  let next = current.reduce((max, row) => Math.max(max, row.sort + 1), 0);
  const changed: Row[] = [];
  for (const { item, attribute } of resolved) {
    const existing = byAttribute.get(attribute.id);
    const group: string | null =
      item.attribute_group_id === undefined
        ? (existing?.attribute_group_id ?? null)
        : item.attribute_group_id === null
          ? null
          : (groups.get(item.attribute_group_id) ?? null);
    const row: Row = {
      environment_id: pageType.environment_id,
      page_type_id: pageType.id,
      attribute_id: attribute.id,
      attribute_group_id: group,
      sort: item.sort ?? existing?.sort ?? next++,
      is_required:
        item.is_required === undefined ? (existing?.is_required ?? null) : item.is_required,
      is_filterable: item.is_filterable ?? existing?.is_filterable ?? false,
      is_list_column: item.is_list_column ?? existing?.is_list_column ?? false,
      created_at: existing?.created_at ?? new Date(),
    };
    byAttribute.set(attribute.id, row);
    changed.push(row);
  }
  const problem = checkLimits([...byAttribute.values()]);
  if (problem) throw problem;
  for (const row of changed) {
    await db
      .insert(schema.pageTypeAttribute)
      .values(row)
      .onConflictDoUpdate({
        target: [
          schema.pageTypeAttribute.environment_id,
          schema.pageTypeAttribute.page_type_id,
          schema.pageTypeAttribute.attribute_id,
        ],
        set: {
          attribute_group_id: row.attribute_group_id,
          sort: row.sort,
          is_required: row.is_required,
          is_filterable: row.is_filterable,
          is_list_column: row.is_list_column,
        },
      });
  }
  return changed.length > 0;
}

/**
 * The role map of an input (`role → atr_…|slug:`) as stored raw ids; every attribute must be
 * assigned to the type.
 */
export async function resolveRoles(
  reader: AttributeReader,
  context: OperationContext,
  pageTypeId: string,
  map: Partial<Record<string, string>>,
): Promise<Record<string, string>> {
  const assigned = new Set(
    ((await assignedRows([pageTypeId])).get(pageTypeId) ?? []).map((row) => row.attribute_id),
  );
  const out: Record<string, string> = {};
  for (const [role, ref] of Object.entries(map)) {
    if (ref === undefined) continue;
    const field = `role_attribute_map.${role}`;
    const found = await reader.find(ref, context);
    if (!found) throw notFound(field);
    if (!assigned.has(found.id)) throw invalid(field, 'not_assigned');
    out[role] = found.id;
  }
  return out;
}

/** Removes assignments; returns the raw ids that were assigned. */
export async function unassign(
  reader: AttributeReader,
  context: OperationContext,
  pageTypeId: string,
  refs: readonly string[],
): Promise<string[]> {
  const ids: string[] = [];
  for (const ref of refs) {
    const found = await reader.find(ref, context);
    if (found) ids.push(found.id);
  }
  if (ids.length === 0) return [];
  const removed = await db
    .delete(schema.pageTypeAttribute)
    .where(
      sql`${schema.pageTypeAttribute.page_type_id} = ${pageTypeId} and ${inArray(schema.pageTypeAttribute.attribute_id, ids)}`,
    )
    .returning({ id: schema.pageTypeAttribute.attribute_id });
  return removed.map((row) => row.id);
}

/** Sets `sort` of assigned attributes; an attribute that is not assigned is NOT_FOUND. */
export async function reorder(
  reader: AttributeReader,
  context: OperationContext,
  pageTypeId: string,
  moves: readonly { attribute_id: string; sort: number }[],
): Promise<void> {
  const assigned = new Set(
    ((await assignedRows([pageTypeId])).get(pageTypeId) ?? []).map((row) => row.attribute_id),
  );
  for (const [index, move] of moves.entries()) {
    const field = `moves[${String(index)}].attribute_id`;
    const found = await reader.find(move.attribute_id, context);
    if (!found || !assigned.has(found.id)) throw notFound(field);
    await db
      .update(schema.pageTypeAttribute)
      .set({ sort: move.sort })
      .where(
        sql`${schema.pageTypeAttribute.page_type_id} = ${pageTypeId} and ${eq(schema.pageTypeAttribute.attribute_id, found.id)}`,
      );
  }
}
