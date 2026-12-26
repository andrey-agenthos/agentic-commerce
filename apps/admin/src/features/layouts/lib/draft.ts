import type { LayoutAllowedActions, StorefrontLayout } from '@commerce/contracts';
import { deepEqual } from '../../../shared/form';

// F27 §8.3 the layout document as the editor reads it, the unsaved field values on top of it, and
// the way from a document path of the API to the field it means.

export type Values = Readonly<Record<string, unknown>>;
export type BlockNode = { id: string; type: string; fields: Values };
export type SectionNode = {
  id: string;
  type: string;
  layout: string;
  variant?: string | null;
  fields: Values;
  slots: Readonly<Record<string, BlockNode>>;
  unplaced?: readonly BlockNode[];
};
export type LayoutDocument = {
  format: 1;
  zones: Readonly<Record<string, readonly SectionNode[]>>;
};

/** A field spec of §8.2; the type-specific options are read where they are used. */
export type FieldSpec = Readonly<Record<string, unknown>> & { type: string };
export type FieldSpecs = Readonly<Record<string, FieldSpec>>;

export type SectionActions = LayoutAllowedActions['sections'][number];

/** Changed field values by node id; null clears a field. */
export type Edits = Readonly<Record<string, Values>>;

export const documentOf = (layout: Pick<StorefrontLayout, 'draft_document'>): LayoutDocument =>
  layout.draft_document as unknown as LayoutDocument;

export const fieldsOf = (specs: Readonly<Record<string, unknown>> | undefined): FieldSpecs =>
  (specs ?? {}) as FieldSpecs;

export const omit = <T>(record: Readonly<Record<string, T>>, key: string): Record<string, T> =>
  Object.fromEntries(Object.entries(record).filter(([name]) => name !== key));

export function findSection(doc: LayoutDocument, id: string | undefined): SectionNode | undefined {
  return Object.values(doc.zones)
    .flat()
    .find((section) => section.id === id);
}

export const nodesOf = (section: SectionNode): (SectionNode | BlockNode)[] => [
  section,
  ...Object.values(section.slots),
  ...(section.unplaced ?? []),
];

/** The value the form shows: the unsaved one, else the one of the draft. */
export function currentValues(node: BlockNode | SectionNode, edits: Edits): Values {
  return { ...node.fields, ...edits[node.id] };
}

/** The title of a section, else its first text: it tells two sections of one type apart. */
export function headlineOf(
  node: SectionNode | BlockNode,
  specs: FieldSpecs,
  edits: Edits,
): string | undefined {
  const values = currentValues(node, edits);
  const texts = Object.keys(specs).filter((key) => specs[key]?.type === 'text');
  return ['title', 'heading', ...texts]
    .filter((key) => texts.includes(key))
    .map((key) => values[key])
    .find((text): text is string => typeof text === 'string' && text !== '');
}

/** Keeps a changed value, or forgets it when it is what the draft already has. */
export function withEdit(
  edits: Edits,
  node: BlockNode | SectionNode,
  key: string,
  value: unknown,
): Edits {
  const rest = omit(edits[node.id] ?? {}, key);
  const same = deepEqual(value ?? null, node.fields[key] ?? null);
  const own = same ? rest : { ...rest, [key]: value };
  const others = omit(edits, node.id);
  return Object.keys(own).length === 0 ? others : { ...others, [node.id]: own };
}

/** The unsaved values whose section or block is still in the draft. */
export function keepKnown(edits: Edits, doc: LayoutDocument): Edits {
  const known = new Set(
    Object.values(doc.zones)
      .flat()
      .flatMap((section) => nodesOf(section).map((node) => node.id)),
  );
  return Object.fromEntries(Object.entries(edits).filter(([id]) => known.has(id)));
}

/** The document to save: the draft with the unsaved values; empty fields are left out. */
export function applyEdits(doc: LayoutDocument, edits: Edits): LayoutDocument {
  const merge = <N extends BlockNode | SectionNode>(node: N): N => ({
    ...node,
    fields: Object.fromEntries(
      Object.entries(currentValues(node, edits)).filter(([, value]) => value !== null),
    ),
  });
  const section = (node: SectionNode): SectionNode => ({
    ...merge(node),
    slots: Object.fromEntries(
      Object.entries(node.slots).map(([slot, block]) => [slot, merge(block)]),
    ),
    ...(node.unplaced ? { unplaced: node.unplaced.map(merge) } : {}),
  });
  return {
    ...doc,
    zones: Object.fromEntries(
      Object.entries(doc.zones).map(([zone, sections]) => [zone, sections.map(section)]),
    ),
  };
}

export type Place = {
  zone: string;
  section: SectionNode | null;
  slot: string | null;
  node: SectionNode | BlockNode | null;
  /** The path inside the node's fields (`items[0].question`), or null for the node itself. */
  field: string | null;
};

const PATH =
  /^(?:draft_document\.)?zones\.([^.[]+)(?:\[(\d+)\](?:\.slots\.([^.]+)|\.unplaced\[(\d+)\])?(?:\.fields\.(.+)|\..+)?)?$/;

/** What a document path of an API error means (`zones.top[0].slots.a.fields.headline`). */
export function placeOf(doc: LayoutDocument, path: string): Place | null {
  const match = PATH.exec(path);
  if (!match) return null;
  const [, zone = '', index, slot, unplaced, field] = match;
  const section = index === undefined ? null : (doc.zones[zone]?.[Number(index)] ?? null);
  const node =
    section === null
      ? null
      : slot !== undefined
        ? (section.slots[slot] ?? null)
        : unplaced !== undefined
          ? (section.unplaced?.[Number(unplaced)] ?? null)
          : section;
  return { zone, section, slot: slot ?? null, node, field: field ?? null };
}
