import { slugify, type Attribute } from '@commerce/contracts';
import { entriesFromObject, entriesToObject, type MetadataEntry } from '../../../shared/form';
import type { MessageDescriptor } from '../../../shared/i18n';
import type { InputType } from './input-types';
import { attributesMessages as m } from './messages';

/** One editable key of `input_config` (F06 §5.13); the API rejects unknown keys, so only these are sent. */
export type ConfigField = {
  key: string;
  label: MessageDescriptor;
  kind: 'boolean' | 'int' | 'decimal' | 'select';
  options?: readonly { value: string; label: MessageDescriptor }[];
  fallback: string | boolean;
};

const SWATCH_MODES = [
  { value: 'color', label: m.fields.swatchColor },
  { value: 'image', label: m.fields.swatchImage },
  { value: 'color_or_image', label: m.fields.swatchEither },
] as const;

const inline: ConfigField = {
  key: 'allow_inline_values',
  label: m.fields.allowInline,
  kind: 'boolean',
  fallback: true,
};

export const CONFIG_FIELDS: Partial<Record<InputType, readonly ConfigField[]>> = {
  dropdown: [inline],
  multiselect: [
    inline,
    { key: 'min_values', label: m.fields.minValues, kind: 'int', fallback: '0' },
    { key: 'max_values', label: m.fields.maxValues, kind: 'int', fallback: '100' },
  ],
  swatch: [
    {
      key: 'swatch_mode',
      label: m.fields.swatchMode,
      kind: 'select',
      options: SWATCH_MODES,
      fallback: 'color_or_image',
    },
  ],
  boolean: [
    { key: 'false_means_unset', label: m.fields.falseMeansUnset, kind: 'boolean', fallback: false },
  ],
  plain_text: [
    { key: 'min_length', label: m.fields.minLength, kind: 'int', fallback: '0' },
    { key: 'max_length', label: m.fields.maxLength, kind: 'int', fallback: '255' },
    { key: 'multiline', label: m.fields.multiline, kind: 'boolean', fallback: false },
  ],
  rich_text: [{ key: 'max_length', label: m.fields.maxLength, kind: 'int', fallback: '10000' }],
  numeric: [
    { key: 'min', label: m.fields.min, kind: 'decimal', fallback: '' },
    { key: 'max', label: m.fields.max, kind: 'decimal', fallback: '' },
    { key: 'decimal_places', label: m.fields.decimalPlaces, kind: 'int', fallback: '2' },
  ],
  url: [{ key: 'max_length', label: m.fields.maxLength, kind: 'int', fallback: '2048' }],
  multi_reference: [
    { key: 'min_values', label: m.fields.minValues, kind: 'int', fallback: '0' },
    { key: 'max_values', label: m.fields.maxValues, kind: 'int', fallback: '100' },
  ],
};

export type AttributeValues = {
  name: string;
  slug: string;
  description: string;
  group_id: string;
  external_reference: string;
  help_text: string;
  placeholder: string;
  config: Record<string, string | boolean>;
  visible_in_storefront: boolean;
  filterable_in_storefront: boolean;
  badge_in_storefront: boolean;
  storefront_search_weight: Attribute['storefront_search_weight'];
  value_sort: Attribute['value_sort'];
  filterable_in_dashboard: boolean;
  available_in_grid: boolean;
  value_required: boolean;
  is_unique: boolean;
  metadata: MetadataEntry[];
  private_metadata: MetadataEntry[];
};

function configValues(
  type: InputType,
  config: Readonly<Record<string, unknown>>,
): Record<string, string | boolean> {
  const out: Record<string, string | boolean> = {};
  for (const field of CONFIG_FIELDS[type] ?? []) {
    const stored = config[field.key];
    if (field.kind === 'boolean')
      out[field.key] = typeof stored === 'boolean' ? stored : Boolean(field.fallback);
    else if (stored === undefined || stored === null) out[field.key] = String(field.fallback);
    else if (typeof stored === 'string' || typeof stored === 'number')
      out[field.key] = String(stored);
    else out[field.key] = JSON.stringify(stored);
  }
  return out;
}

export function toValues(attribute: Attribute): AttributeValues {
  return {
    name: attribute.name,
    slug: attribute.slug,
    description: attribute.description ?? '',
    group_id: attribute.group?.id ?? '',
    external_reference: attribute.external_reference ?? '',
    help_text: attribute.help_text ?? '',
    placeholder: attribute.placeholder ?? '',
    config: configValues(attribute.input_type, attribute.input_config),
    visible_in_storefront: attribute.visible_in_storefront,
    filterable_in_storefront: attribute.filterable_in_storefront,
    badge_in_storefront: attribute.badge_in_storefront,
    storefront_search_weight: attribute.storefront_search_weight,
    value_sort: attribute.value_sort,
    filterable_in_dashboard: attribute.filterable_in_dashboard,
    available_in_grid: attribute.available_in_grid,
    value_required: attribute.value_required,
    is_unique: attribute.is_unique,
    metadata: entriesFromObject(attribute.metadata),
    private_metadata: entriesFromObject(attribute.private_metadata),
  };
}

/** The new `input_config`: the stored keys with the edited ones replaced (numbers as numbers). */
export function configPayload(
  type: InputType,
  stored: Readonly<Record<string, unknown>>,
  values: Readonly<Record<string, string | boolean>>,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...stored };
  for (const field of CONFIG_FIELDS[type] ?? []) {
    const raw = values[field.key];
    if (field.kind === 'boolean') next[field.key] = raw === true;
    else if (field.kind === 'int') next[field.key] = Number(raw);
    else if (field.kind === 'decimal') {
      if (raw === '' || raw === undefined) next[field.key] = undefined;
      else next[field.key] = String(raw);
    } else next[field.key] = String(raw);
  }
  return next;
}

const nullable = (text: string): string | null => (text.trim() === '' ? null : text.trim());

/** The `attribute.update` fields (everything but `id` and `expected_version`). */
export function updatePayload(
  values: AttributeValues,
  attribute: Attribute,
  options: { slugEditable: boolean },
): Record<string, unknown> {
  return {
    name: values.name.trim(),
    ...(options.slugEditable ? { slug: values.slug } : {}),
    description: nullable(values.description),
    group_id: nullable(values.group_id),
    external_reference: nullable(values.external_reference),
    help_text: nullable(values.help_text),
    placeholder: nullable(values.placeholder),
    input_config: configPayload(attribute.input_type, attribute.input_config, values.config),
    visible_in_storefront: values.visible_in_storefront,
    filterable_in_storefront: values.visible_in_storefront && values.filterable_in_storefront,
    badge_in_storefront: values.visible_in_storefront && values.badge_in_storefront,
    storefront_search_weight: values.storefront_search_weight,
    value_sort: values.value_sort,
    filterable_in_dashboard: values.filterable_in_dashboard,
    available_in_grid: values.available_in_grid,
    value_required: values.value_required,
    is_unique: values.is_unique,
    metadata: entriesToObject(values.metadata),
    private_metadata: entriesToObject(values.private_metadata),
  };
}

/** The slug the API derives from a name (đ, ž, Cyrillic), so what the form shows is what is stored. */
export const slugOf = (name: string): string => slugify(name).slice(0, 100).replace(/-+$/, '');
export const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
