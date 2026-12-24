import {
  encodePublicId,
  type AssignedAttribute,
  type AssignedAttributeValue,
} from '@commerce/contracts';
import { db, inArray, schema } from '@commerce/db';
import {
  allowedAttributes,
  heldRows,
  selectionAxesOf,
  type HeldRow,
  type OwnerKind,
} from './assignment-store.js';
import type { AttributeDependencies } from './ports.js';
import { REFERENCE_PREFIX } from './references.js';
import {
  displayOf,
  elementOf,
  groupAssignments,
  prepare,
  REFERENCE_FIELDS,
} from './storefront-projection.js';

// F06 §9.1 for the admin (F06.15): what products and variants hold, embedded in the F07 outputs.
// It shares the element of each input type with the storefront projection, and differs in what it
// may leave out: nothing. Attributes hidden from the storefront, archived values, files without a
// delivery URL and targets no channel shows are all here, because an editor must see what it saves.

type AttributeRow = schema.AttributeRow;

async function groupNames(ids: readonly string[]) {
  if (ids.length === 0) return new Map<string, { id: string; slug: string; name: string }>();
  const rows = await db
    .select({
      id: schema.attributeGroup.id,
      slug: schema.attributeGroup.slug,
      name: schema.attributeGroup.name,
    })
    .from(schema.attributeGroup)
    .where(inArray(schema.attributeGroup.id, [...ids]));
  return new Map(
    rows.map((row) => [
      row.id,
      { id: encodePublicId('atg', row.id), slug: row.slug, name: row.name },
    ]),
  );
}

/** The target of a reference row whose entity can no longer be described (deleted, not built). */
function unresolvedReference(row: HeldRow) {
  for (const [field, entity] of REFERENCE_FIELDS) {
    const target = row.value[field];
    if (target) {
      return {
        entity_type: entity,
        id: encodePublicId(REFERENCE_PREFIX[entity], target),
        slug: null,
        name: row.value.name,
      };
    }
  }
  return undefined;
}

function valueOf(
  projector: Awaited<ReturnType<typeof prepare>>,
  attribute: AttributeRow,
  row: HeldRow,
): AssignedAttributeValue {
  const base = {
    id: encodePublicId('atv', row.value.id),
    slug: row.value.slug,
    name: row.value.name,
    is_archived: row.value.is_archived,
  };
  const element = elementOf(projector, attribute, row.value);
  if (row.value.file_asset_id) {
    const file = element?.['file'] as
      { url: string; content_type: string; name: string; size: number } | undefined;
    return {
      ...base,
      file: {
        asset: encodePublicId('ast', row.value.file_asset_id),
        url: file?.url ?? null,
        content_type: file?.content_type ?? null,
        name: file?.name ?? row.value.name,
        size: file?.size ?? null,
      },
    };
  }
  if (!element) {
    const reference = unresolvedReference(row);
    return reference ? { ...base, reference } : base;
  }
  return { ...base, ...element, id: base.id };
}

/** `attributes[]` of the owners (all of one product type), by raw owner id. */
export async function assignedAttributesOf(
  deps: AttributeDependencies,
  kind: OwnerKind,
  typeId: string,
  ownerIds: readonly string[],
): Promise<Map<string, AssignedAttribute[]>> {
  const out = new Map<string, AssignedAttribute[]>();
  if (ownerIds.length === 0) return out;
  const allowed = [...(await allowedAttributes(kind, typeId)).values()].sort(
    (a, b) => a.sort - b.sort,
  );
  if (allowed.length === 0) return out;
  const held = await heldRows(
    kind,
    ownerIds,
    allowed.map((entry) => entry.attribute.id),
  );
  if (held.size === 0) return out;
  const attributes = new Map(allowed.map((entry) => [entry.attribute.id, entry.attribute]));
  const projector = await prepare(deps, {}, attributes, [...held.values()].flat());
  const overrides = await groupAssignments(kind, typeId);
  const groupOf = (attribute: AttributeRow) =>
    overrides.get(attribute.id) ?? attribute.attribute_group_id;
  const groups = await groupNames([
    ...new Set(allowed.flatMap((entry) => groupOf(entry.attribute) ?? [])),
  ]);
  const displays = new Map(
    kind === 'variant'
      ? (await selectionAxesOf(typeId)).map((axis) => [axis.attribute.id, axis.display])
      : [],
  );
  for (const [ownerId, rows] of held) {
    const list: AssignedAttribute[] = [];
    for (const { attribute, override, selection } of allowed) {
      const values = rows
        .filter((row) => row.attributeId === attribute.id)
        .map((row) => valueOf(projector, attribute, row));
      if (values.length === 0) continue;
      const groupId = groupOf(attribute);
      list.push({
        attribute: {
          id: encodePublicId('atr', attribute.id),
          slug: attribute.slug,
          name: attribute.name,
          input_type: attribute.input_type,
          unit: attribute.unit,
          help_text: attribute.help_text,
          group: groupId ? (groups.get(groupId) ?? null) : null,
          is_variant_selection: selection,
          selection_display: selection ? (displays.get(attribute.id) ?? null) : null,
          // An option is always required (BR-F06-22).
          required: selection || (override ?? attribute.value_required),
        },
        values,
        display_value: displayOf(attribute, values),
      });
    }
    out.set(ownerId, list);
  }
  return out;
}
