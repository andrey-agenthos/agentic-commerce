import { entriesToObject, type MetadataEntry } from '../../../shared/form';
import {
  type ENTITY_TYPES,
  isChoiceType,
  isFacetable,
  isReferenceType,
  UNIQUE_TYPES,
  type AttributeKind,
  type InputType,
  type UnitSystem,
} from './input-types';

/** A value that is created together with the attribute; `swatch_hex` is '' unless it is a swatch. */
export type ValueDraft = { name: string; swatch_hex: string };

export type CreateValues = {
  attribute_type: AttributeKind;
  input_type: InputType;
  name: string;
  slug: string;
  description: string;
  group_id: string;
  entity_type: (typeof ENTITY_TYPES)[number];
  unit_system: UnitSystem;
  unit: string;
  unit_label: string;
  values: ValueDraft[];
  value_required: boolean;
  visible_in_storefront: boolean;
  filterable_in_storefront: boolean;
  badge_in_storefront: boolean;
  filterable_in_dashboard: boolean;
  available_in_grid: boolean;
  is_unique: boolean;
  metadata: MetadataEntry[];
  private_metadata: MetadataEntry[];
};

/** The defaults of the API (F06 §5.1), so that the switches show what an untouched save stores. */
export const blankValues = (kind: AttributeKind, type: InputType): CreateValues => ({
  attribute_type: kind,
  input_type: type,
  name: '',
  slug: '',
  description: '',
  group_id: '',
  entity_type: 'product',
  unit_system: 'none',
  unit: '',
  unit_label: '',
  values: [],
  value_required: false,
  visible_in_storefront: true,
  filterable_in_storefront: false,
  badge_in_storefront: false,
  filterable_in_dashboard: true,
  available_in_grid: true,
  is_unique: false,
  metadata: [],
  private_metadata: [],
});

/** A row that was opened and left empty is not a value. */
export const isBlankDraft = (draft: ValueDraft): boolean =>
  draft.name.trim() === '' && draft.swatch_hex === '';

/** The rows that are sent, each with its index in the form (where its errors belong). */
export const sentDrafts = (values: CreateValues) =>
  isChoiceType(values.input_type)
    ? values.values
        .map((draft, index) => ({ draft, index }))
        .filter((row) => !isBlankDraft(row.draft))
    : [];

const optional = (text: string) => (text.trim() === '' ? undefined : text.trim());

/** The `attribute.create` input: only what the chosen input type accepts. */
export function createPayload(values: CreateValues) {
  const type = values.input_type;
  const drafts = sentDrafts(values);
  const slug = optional(values.slug);
  const description = optional(values.description);
  const group = optional(values.group_id);
  const custom = values.unit_system === 'custom';
  return {
    attribute_type: values.attribute_type,
    input_type: type,
    name: values.name.trim(),
    ...(slug === undefined ? {} : { slug }),
    ...(description === undefined ? {} : { description }),
    ...(group === undefined ? {} : { group_id: group }),
    ...(isReferenceType(type) ? { entity_type: values.entity_type } : {}),
    ...(type === 'numeric' && values.unit_system !== 'none'
      ? {
          unit_system: values.unit_system,
          ...(custom ? { unit_label: values.unit_label.trim() } : { unit: values.unit }),
        }
      : {}),
    value_required: values.value_required,
    visible_in_storefront: values.visible_in_storefront,
    filterable_in_storefront:
      values.visible_in_storefront && values.filterable_in_storefront && isFacetable(type),
    badge_in_storefront: values.visible_in_storefront && values.badge_in_storefront,
    filterable_in_dashboard: values.filterable_in_dashboard,
    available_in_grid: values.available_in_grid,
    is_unique: values.is_unique && UNIQUE_TYPES.includes(type),
    metadata: entriesToObject(values.metadata),
    private_metadata: entriesToObject(values.private_metadata),
    ...(drafts.length === 0
      ? {}
      : {
          values: drafts.map(({ draft }) => ({
            name: draft.name.trim(),
            ...(type === 'swatch' ? { swatch_hex: draft.swatch_hex } : {}),
          })),
        }),
  };
}

/** `values[1].name` of the request, where blank rows are left out, as the row of the form. */
export function draftField(field: string, values: CreateValues): string {
  const match = /^values\[(\d+)\](.*)$/.exec(field);
  if (!match) return field;
  const row = sentDrafts(values)[Number(match[1])];
  return row ? `values[${String(row.index)}]${match[2] ?? ''}` : field;
}
