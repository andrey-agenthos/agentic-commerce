import type { Attribute } from '@commerce/contracts';
import type { JSONContent } from '@tiptap/react';
import { blocksFromDoc, docFromBlocks } from './rich-text-blocks';

/**
 * The value model of the attribute field renderer (F06 §12.4). An owner's held values arrive as
 * `AttributeAssignmentOutput` (§9.1), become a draft per attribute while the user edits, and leave
 * as the `AttributeInput` entry of §9.2.5 (`{attribute, <input_type>: …}`).
 */

export type InputType = Attribute['input_type'];

/** One assignment of the owner's type, in the shape the renderer lays out. */
export type RendererAssignment = {
  attribute: Attribute;
  sort_order: number;
  /** The effective group (assignment override, else the attribute's group). */
  group: { id: string; slug: string; name: string } | null;
  /** Effectively required (selection attributes always are). */
  required: boolean;
  is_variant_selection?: boolean;
};

/** One element of `AttributeAssignmentOutput.values` (§9.1); admin adds `is_archived`. */
export type AssignedElement = {
  id?: string;
  slug?: string | null;
  name?: string;
  is_archived?: boolean;
  swatch?: { hex: string | null } | null;
  boolean?: boolean;
  plain_text?: string;
  rich_text?: unknown;
  numeric?: { value: string; unit: string | null };
  date?: string;
  date_time?: string;
  file?: { asset?: string; name?: string; size?: number; content_type?: string; url?: string };
  reference?: { entity_type: string; id: string; slug?: string | null; name: string };
  url?: string;
  email?: string;
};

/** `AttributeAssignmentOutput` (§9.1) as far as the renderer reads it. */
export type AssignedValue = {
  attribute: { id: string };
  values: readonly AssignedElement[];
  display_value?: string;
};

export type ChoiceRef = {
  /** `atv_…`; null for a value typed inline that is created on save (`{new: name}`). */
  id: string | null;
  name: string;
  hex?: string | null;
  archived?: boolean;
};
export type FileRef = { id: string; name: string; size?: number; contentType?: string };
export type RefTarget = { id: string; label: string; secondary?: string };

export type AttributeDraft =
  | { kind: 'choice'; values: ChoiceRef[] }
  | { kind: 'boolean'; value: boolean | null }
  | { kind: 'text'; value: string }
  | { kind: 'rich'; value: JSONContent | null }
  | { kind: 'numeric'; value: string; unit: string | null }
  | { kind: 'file'; value: FileRef | null }
  | { kind: 'reference'; values: RefTarget[] };

export const isChoice = (type: InputType) =>
  type === 'dropdown' || type === 'multiselect' || type === 'swatch';
export const isMultiple = (type: InputType) => type === 'multiselect' || type === 'multi_reference';
export const isReference = (type: InputType) => type === 'reference' || type === 'multi_reference';

/** Types laid out two per row on wide screens (§12.4.1); the rest take the full width. */
export const COMPACT_TYPES: readonly InputType[] = [
  'dropdown',
  'swatch',
  'boolean',
  'numeric',
  'date',
  'date_time',
  'url',
  'email',
  'plain_text',
  'reference',
];

export function isCompact(attribute: Attribute): boolean {
  if (attribute.input_type === 'plain_text') return attribute.input_config['multiline'] !== true;
  return COMPACT_TYPES.includes(attribute.input_type);
}

export function emptyDraft(attribute: Attribute): AttributeDraft {
  const type = attribute.input_type;
  if (isChoice(type)) return { kind: 'choice', values: [] };
  if (isReference(type)) return { kind: 'reference', values: [] };
  if (type === 'boolean') return { kind: 'boolean', value: null };
  if (type === 'rich_text') return { kind: 'rich', value: null };
  if (type === 'numeric') return { kind: 'numeric', value: '', unit: attribute.unit };
  if (type === 'file') return { kind: 'file', value: null };
  return { kind: 'text', value: '' };
}

/** The draft of what an owner holds (or the empty draft). */
export function draftFromValue(
  attribute: Attribute,
  held: AssignedValue | undefined,
): AttributeDraft {
  const values = held?.values ?? [];
  const draft = emptyDraft(attribute);
  const first = values[0];
  if (!first) return draft;
  switch (draft.kind) {
    case 'choice':
      return {
        kind: 'choice',
        values: values.map((value) => ({
          id: value.id ?? null,
          name: value.name ?? value.slug ?? '',
          hex: value.swatch?.hex ?? null,
          archived: value.is_archived === true,
        })),
      };
    case 'boolean':
      return { kind: 'boolean', value: first.boolean ?? null };
    case 'rich':
      return { kind: 'rich', value: docFromBlocks(first.rich_text) };
    case 'numeric':
      return {
        kind: 'numeric',
        value: first.numeric?.value ?? '',
        unit: first.numeric?.unit ?? attribute.unit,
      };
    case 'file':
      return first.file?.asset
        ? {
            kind: 'file',
            value: {
              id: first.file.asset,
              name: first.file.name ?? first.file.asset,
              ...(first.file.size === undefined ? {} : { size: first.file.size }),
              ...(first.file.content_type === undefined
                ? {}
                : { contentType: first.file.content_type }),
            },
          }
        : draft;
    case 'reference':
      return {
        kind: 'reference',
        values: values.flatMap((value) =>
          value.reference ? [{ id: value.reference.id, label: value.reference.name }] : [],
        ),
      };
    case 'text': {
      const text =
        first.plain_text ?? first.date ?? first.date_time ?? first.url ?? first.email ?? '';
      return { kind: 'text', value: text };
    }
  }
}

export function isEmptyDraft(draft: AttributeDraft): boolean {
  switch (draft.kind) {
    case 'choice':
    case 'reference':
      return draft.values.length === 0;
    case 'boolean':
      return draft.value === null;
    case 'text':
      return draft.value.trim() === '';
    case 'rich':
      return blocksFromDoc(draft.value) === null;
    case 'numeric':
      return draft.value.trim() === '';
    case 'file':
      return draft.value === null;
  }
}

/** Satisfies a required attribute at publish (§5.13.4: `false_means_unset` needs `true`). */
export function satisfiesRequired(attribute: Attribute, draft: AttributeDraft): boolean {
  if (draft.kind === 'boolean' && attribute.input_config['false_means_unset'] === true) {
    return draft.value === true;
  }
  return !isEmptyDraft(draft);
}

const choiceToken = (value: ChoiceRef) => (value.id === null ? { new: value.name } : value.id);

/** The value of the `<input_type>` key of an AttributeInput entry; null clears (§8.2). */
export function toValueInput(attribute: Attribute, draft: AttributeDraft): unknown {
  if (isEmptyDraft(draft)) return null;
  switch (draft.kind) {
    case 'choice':
      return attribute.input_type === 'multiselect'
        ? { values: draft.values.map(choiceToken) }
        : { value: choiceToken(draft.values[0] as ChoiceRef) };
    case 'boolean':
      return draft.value;
    case 'text':
      return draft.value.trim();
    case 'rich':
      return blocksFromDoc(draft.value);
    case 'numeric': {
      const value = draft.value.trim().replace(',', '.');
      return draft.unit === null || draft.unit === attribute.unit
        ? value
        : { value, unit: draft.unit };
    }
    case 'file':
      return draft.value ? { asset: draft.value.id } : null;
    case 'reference':
      return attribute.input_type === 'multi_reference'
        ? { ids: draft.values.map((value) => value.id) }
        : { id: draft.values[0]?.id };
  }
}

/** The AttributeInput entry of §9.2.5 (`product.update` / `variant.update` `attributes[]`). */
export function toAttributeEntry(
  attribute: Attribute,
  draft: AttributeDraft,
): { attribute: string } & Record<string, unknown> {
  return { attribute: attribute.id, [attribute.input_type]: toValueInput(attribute, draft) };
}

type Formatters = { date: (iso: string) => string; dateTime: (iso: string) => string };

/** The value as a reader sees it (read-only mode, datagrid cells); '' when empty. */
export function displayDraft(
  attribute: Attribute,
  draft: AttributeDraft,
  format: Formatters,
  booleanNames: { yes: string; no: string },
): string {
  switch (draft.kind) {
    case 'choice':
      return draft.values.map((value) => value.name).join(', ');
    case 'reference':
      return draft.values.map((value) => value.label).join(', ');
    case 'boolean':
      return draft.value === null ? '' : draft.value ? booleanNames.yes : booleanNames.no;
    case 'numeric': {
      if (draft.value.trim() === '') return '';
      const unit = attribute.unit_label ?? draft.unit ?? '';
      return unit === '' ? draft.value : `${draft.value} ${unit}`;
    }
    case 'file':
      return draft.value?.name ?? '';
    case 'rich': {
      const blocks = blocksFromDoc(draft.value);
      return (blocks?.blocks ?? [])
        .map((block) => (typeof block.data['text'] === 'string' ? block.data['text'] : ''))
        .join(' ')
        .replace(/<[^>]+>/g, '');
    }
    case 'text':
      if (draft.value === '') return '';
      if (attribute.input_type === 'date') return format.date(draft.value);
      if (attribute.input_type === 'date_time') return format.dateTime(draft.value);
      return draft.value;
  }
}
