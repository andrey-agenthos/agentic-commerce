import { ApiRequestError } from '@commerce/api-client';
import type { AssignedAttribute } from '@commerce/contracts';
import { deepEqual } from '../../../shared/form';
import {
  draftFromValue,
  emptyDraft,
  isEmptyDraft,
  toAttributeEntry,
  type AttributeDraft,
  type RendererAssignment,
} from '../../attributes';

/** The attribute values of a product or variant in its form: drafts by attribute id, empty ones left out. */
export type AttributeDrafts = Record<string, AttributeDraft>;

export const draftsOf = (held: readonly AssignedAttribute[]): AttributeDrafts =>
  Object.fromEntries(
    held.map((item) => [item.attribute.id, draftFromValue(item.attribute, item)] as const),
  );

/**
 * One draft changed. A draft that is back to untouched-empty leaves the record when the owner
 * holds no value for it, so typing and deleting again does not leave the form dirty.
 */
export function withDraft(
  drafts: AttributeDrafts,
  base: AttributeDrafts,
  assignment: RendererAssignment,
  draft: AttributeDraft,
): AttributeDrafts {
  const id = assignment.attribute.id;
  const rest = Object.fromEntries(Object.entries(drafts).filter(([key]) => key !== id));
  return !(id in base) && deepEqual(draft, emptyDraft(assignment.attribute))
    ? rest
    : { ...rest, [id]: draft };
}

export type AttributeEntry = ReturnType<typeof toAttributeEntry>;

/** The `attributes[]` of a save: only what changed, a cleared attribute as null (F06 §12.4.1). */
export function attributeEntries(
  assignments: readonly RendererAssignment[],
  next: AttributeDrafts,
  base: AttributeDrafts,
): AttributeEntry[] {
  return assignments.flatMap(({ attribute }) => {
    const empty = emptyDraft(attribute);
    const before = base[attribute.id] ?? empty;
    const after = next[attribute.id] ?? empty;
    if (deepEqual(before, after) || (isEmptyDraft(before) && isEmptyDraft(after))) return [];
    return [toAttributeEntry(attribute, after)];
  });
}

/** Entries as sent, with where the API reports their errors and where the form shows them. */
export type SentEntries = {
  entries: readonly AttributeEntry[];
  /** `` or `variants[0].`: what precedes `attributes[i]` in an error field. */
  from: string;
  /** `` or `variant.`: what precedes `attributes` in the form. */
  to: string;
};

function formField(field: string, sent: readonly SentEntries[]): string {
  for (const { entries, from, to } of sent) {
    const path = `${from}attributes`;
    if (field === path) return `${to}attributes`;
    if (!field.startsWith(`${path}[`)) continue;
    const entry = entries[Number.parseInt(field.slice(path.length + 1), 10)];
    if (entry) return `${to}attributes.${entry.attribute}`;
  }
  return field;
}

/** Runs a save; an error on `attributes[2].numeric` is reported on that attribute's row instead. */
export async function sendAttributes<T>(
  sent: readonly SentEntries[],
  run: () => Promise<T>,
): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (!(error instanceof ApiRequestError) || error.body === null) throw error;
    throw new ApiRequestError(
      error.status,
      {
        ...error.body,
        errors: error.body.errors.map((item) =>
          item.field ? { ...item, field: formField(item.field, sent) } : item,
        ),
      },
      error.requestId,
    );
  }
}
