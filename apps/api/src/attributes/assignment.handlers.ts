import {
  ApiError,
  attributeError,
  decodePublicId,
  encodePublicId,
  type attributeBulkAssign,
  type catalogCompleteness,
} from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { selectionSignature } from '../products/rules.js';
import {
  heldRows,
  isMultiValued,
  loadOwner,
  OWNER_KINDS,
  type OwnerKind,
} from './assignment-store.js';
import type { DatabaseAttributeAssignments } from './assignments.js';
import type { CompletenessService } from './completeness.js';
import type { AttributeDependencies } from './ports.js';
import { assertFamilyPermission, environmentOf, findAttribute, writeAudit } from './support.js';

const PREFIX = { product: 'prd', variant: 'var', page: 'pag' } as const;

/** Pages also need the permission of their own module (§9.2.5). */
function assertPagePermission(
  context: OperationContext,
  kinds: readonly OwnerKind[],
  code: 'pages:read' | 'pages:write',
): void {
  if (kinds.includes('page') && !context.principal.permissions.has(code)) {
    throw new ApiError({ code: 'PERMISSION_DENIED', details: { missing_permissions: [code] } });
  }
}

/** `prd_…`, `var_…` or `pag_…` to an owner; null when it is none of them. */
function ownerOf(publicId: string): { kind: OwnerKind; id: string } | null {
  for (const kind of OWNER_KINDS) {
    const id = decodePublicId(PREFIX[kind], publicId);
    if (id) return { kind, id };
  }
  return null;
}

/** F06 §9.2.5: `attribute.bulk_assign` and `catalog.completeness`. */
export function assignmentHandlers(
  deps: AttributeDependencies,
  assignments: DatabaseAttributeAssignments,
  completeness: CompletenessService,
) {
  /** The selection signature of a variant after a write (§8.3), checked against its siblings. */
  async function settleVariant(variantId: string, field: string): Promise<void> {
    const state = (await assignments.selection([variantId])).get(variantId);
    if (!state || state.axes === 0) return;
    if (state.pairs.length < state.axes) {
      throw attributeError('VARIANT_SELECTION_INCOMPLETE', field, {
        missing: state.axes - state.pairs.length,
      });
    }
    const signature = selectionSignature(state.pairs);
    const info = await loadOwner({ kind: 'variant', id: variantId });
    if (!info) return;
    const [other] = await db
      .select({ id: schema.productVariant.id })
      .from(schema.productVariant)
      .where(
        sql`${schema.productVariant.product_id} = ${info.productId}
          and ${schema.productVariant.selection_signature} = ${signature}
          and ${schema.productVariant.deleted_at} is null and ${schema.productVariant.id} <> ${variantId}`,
      )
      .limit(1);
    if (other) {
      throw attributeError('DUPLICATE_VARIANT_COMBINATION', field, {
        existing_variant: encodePublicId('var', other.id),
      });
    }
    await db
      .update(schema.productVariant)
      .set({ selection_signature: signature })
      .where(sql`${schema.productVariant.id} = ${variantId}`);
  }

  const bulkAssign: OperationHandler<typeof attributeBulkAssign> = async (input, context) => {
    const environment = environmentOf(context);
    assertPagePermission(context, [input.owner_kind], 'pages:write');
    const attribute = await findAttribute(environment.id, input.attribute, { field: 'attribute' });
    assertFamilyPermission(context, attribute.attribute_type);
    const keys = Object.keys(input.value_input);
    if (keys.length !== 1 || keys[0] !== attribute.input_type) {
      throw new ApiError({
        code: 'INVALID',
        field: 'value_input',
        details: { reason: 'wrong_input_key', expected: attribute.input_type },
      });
    }
    if (input.mode !== 'replace' && !isMultiValued(attribute.input_type)) {
      throw new ApiError({
        code: 'INVALID',
        field: 'mode',
        details: { reason: 'mode_requires_multi_valued_attribute' },
      });
    }
    const key = attribute.input_type;
    const results: {
      owner: string;
      updated: boolean;
      changes: Record<string, [unknown, unknown]>;
      errors: {
        code: string;
        field?: string;
        message: string;
        details?: Record<string, unknown>;
      }[];
    }[] = [];
    const touchedProducts = new Set<string>();

    for (const publicId of input.owner_ids) {
      const owner = ownerOf(publicId);
      const result: (typeof results)[number] = {
        owner: publicId,
        updated: false,
        changes: {},
        errors: [],
      };
      results.push(result);
      if (!owner || owner.kind !== input.owner_kind) {
        result.errors.push({ code: 'NOT_FOUND', field: 'owner_ids', message: 'Not found.' });
        continue;
      }
      try {
        // One savepoint per owner: a failed owner leaves the others as they are.
        await db.transaction(async () => {
          const info = await loadOwner(owner);
          if (!info) throw new ApiError({ code: 'NOT_FOUND', field: 'owner_ids' });
          const value = await valueFor(
            attribute,
            info.kind,
            owner.id,
            input.mode,
            input.value_input[key],
          );
          result.changes = await assignments.set(
            owner,
            [{ attribute: encodePublicId('atr', attribute.id), [key]: value }],
            context,
          );
          if (owner.kind === 'variant') await settleVariant(owner.id, 'value_input');
          if (info.productId !== null) touchedProducts.add(info.productId);
        });
        result.updated = true;
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
        result.changes = {};
        result.errors = error.items.map((item) => ({
          code: item.code,
          ...(item.field === undefined ? {} : { field: item.field }),
          message: item.message,
          ...(item.details === undefined ? {} : { details: item.details }),
        }));
      }
    }
    await completeness.refreshProducts([...touchedProducts]);
    const updated = results.filter((result) => result.updated);
    if (updated.length > 0) {
      await writeAudit(deps.audit, context, {
        operation: 'attribute.bulk_assign',
        action: 'update',
        resource: { type: 'attribute', id: attribute.id, display: attribute.name },
        context: {
          owner_kind: input.owner_kind,
          mode: input.mode,
          items_count: updated.length,
          owners: updated.slice(0, 100).map((result) => result.owner),
        },
      });
    }
    return { results, updated_count: updated.length };
  };

  /** The value to write for `mode`: add and remove start from what the owner holds. */
  async function valueFor(
    attribute: schema.AttributeRow,
    kind: OwnerKind,
    ownerId: string,
    mode: 'replace' | 'add' | 'remove',
    given: unknown,
  ): Promise<unknown> {
    if (mode === 'replace') return given;
    const listKey = attribute.input_type === 'multiselect' ? 'values' : 'ids';
    const wanted = ((given as Record<string, unknown> | null)?.[listKey] ?? []) as unknown[];
    const held = (await heldRows(kind, [ownerId], [attribute.id])).get(ownerId) ?? [];
    const current: unknown[] = held.map((row) =>
      attribute.input_type === 'multiselect'
        ? encodePublicId('atv', row.value.id)
        : referenceId(row.value),
    );
    // Tokens (`slug:x`, `ext:y`) are compared as the ids they name; unresolved ones (`{new}`) are kept for add.
    const environmentId = (await loadOwner({ kind, id: ownerId }))?.environmentId as string;
    const resolved =
      attribute.input_type === 'multiselect'
        ? await assignments.choiceIds(environmentId, attribute, wanted)
        : wanted;
    const unresolved =
      attribute.input_type === 'multiselect'
        ? wanted.filter((item) => typeof item !== 'string')
        : [];
    const next =
      mode === 'add'
        ? [...new Set([...current, ...resolved]), ...unresolved]
        : current.filter((known) => !resolved.includes(known));
    return { [listKey]: next };
  }

  const completenessOp: OperationHandler<typeof catalogCompleteness> = async (input, context) => {
    const owners = input.owner_ids.map((publicId) => {
      const owner = ownerOf(publicId);
      if (!owner) throw new ApiError({ code: 'NOT_FOUND', field: 'owner_ids' });
      return { ...owner, publicId };
    });
    assertPagePermission(
      context,
      owners.map((owner) => owner.kind),
      'pages:read',
    );
    for (const owner of owners) {
      if (!(await loadOwner(owner))) throw new ApiError({ code: 'NOT_FOUND', field: 'owner_ids' });
    }
    const missing = await completeness.evaluate(owners);
    const productIds = owners.filter((owner) => owner.kind === 'product').map((owner) => owner.id);
    const incomplete = await completeness.incompleteProducts(productIds);
    return {
      items: owners.map((owner) => {
        const list = missing.get(`${owner.kind}:${owner.id}`) ?? [];
        return {
          owner: owner.publicId,
          missing: list.map((item) => ({
            attribute: encodePublicId('atr', item.attribute),
            slug: item.slug,
            name: item.name,
            level: owner.kind,
          })),
          incomplete: owner.kind === 'product' ? incomplete.has(owner.id) : list.length > 0,
        };
      }),
    };
  };

  return { bulkAssign, completeness: completenessOp };
}

const REFERENCE_PREFIXES: [keyof schema.AttributeValueRow, string][] = [
  ['reference_product_id', 'prd'],
  ['reference_variant_id', 'var'],
  ['reference_category_id', 'cat'],
  ['reference_collection_id', 'col'],
  ['reference_page_id', 'pag'],
  ['reference_brand_id', 'brd'],
];

function referenceId(value: schema.AttributeValueRow): string {
  for (const [field, prefix] of REFERENCE_PREFIXES) {
    const id = value[field];
    if (typeof id === 'string') return encodePublicId(prefix, id);
  }
  return value.id;
}

export type { OperationContext };
