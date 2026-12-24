import type { Attribute } from '@commerce/contracts';
import { attributesMessages as m } from './messages';

export type InputType = Attribute['input_type'];
export type AttributeKind = Attribute['attribute_type'];
export type UnitSystem = Attribute['unit_system'];

/** The 14 input types in the groups of the type select (F06 §12.2). */
export const INPUT_TYPE_GROUPS = [
  { label: m.picker.groupChoices, types: ['dropdown', 'multiselect', 'swatch', 'boolean'] },
  { label: m.picker.groupText, types: ['plain_text', 'rich_text'] },
  { label: m.picker.groupNumbers, types: ['numeric', 'date', 'date_time'] },
  { label: m.picker.groupFiles, types: ['file', 'url', 'email'] },
  { label: m.picker.groupReferences, types: ['reference', 'multi_reference'] },
] as const satisfies readonly { label: unknown; types: readonly InputType[] }[];

export const ATTRIBUTE_KINDS = [
  { value: 'product_type', label: m.usedFor.product_type },
  { value: 'page_type', label: m.usedFor.page_type },
  { value: 'customer_type', label: m.usedFor.customer_type },
] as const;

/** The `?type=` of the navigation links (`product|page|customer`) as an attribute type. */
export function kindOfParam(param: string | undefined): AttributeKind | undefined {
  if (param === 'product') return 'product_type';
  if (param === 'page') return 'page_type';
  if (param === 'customer') return 'customer_type';
  return undefined;
}

export const isChoiceType = (type: InputType): boolean =>
  type === 'dropdown' || type === 'multiselect' || type === 'swatch';
export const isReferenceType = (type: InputType): boolean =>
  type === 'reference' || type === 'multi_reference';
/** The Values card shows predefined, boolean and reference attributes. */
export const hasValues = (type: InputType): boolean =>
  isChoiceType(type) || type === 'boolean' || isReferenceType(type);

/** F06 §5.13.15: the types a storefront filter can be built on. */
export const FACETABLE_TYPES: readonly InputType[] = [
  'dropdown',
  'multiselect',
  'swatch',
  'boolean',
  'numeric',
  'date',
  'date_time',
  'reference',
  'multi_reference',
];
export const isFacetable = (type: InputType): boolean => FACETABLE_TYPES.includes(type);
export const UNIQUE_TYPES: readonly InputType[] = ['plain_text', 'numeric', 'url', 'email', 'date'];

/** Unit codes of the catalog by system (F06 §5.13.7); the API rejects a code outside the system. */
export const UNITS: Readonly<Record<string, readonly string[]>> = {
  weight: ['mg', 'g', 'kg', 't', 'oz', 'lb', 'st'],
  length: ['mm', 'cm', 'dm', 'm', 'km', 'in', 'ft', 'yd', 'mi'],
  area: ['mm2', 'cm2', 'dm2', 'm2', 'ha', 'km2', 'in2', 'ft2', 'yd2', 'ac'],
  volume: ['ml', 'cl', 'dl', 'l', 'm3', 'cm3', 'tsp', 'tbsp', 'fl_oz', 'cup', 'pt', 'qt', 'gal'],
  temperature: ['c', 'f', 'k'],
  time: ['ms', 's', 'min', 'h', 'd', 'wk', 'mo', 'yr'],
  data_size: ['b', 'kb', 'mb', 'gb', 'tb', 'kib', 'mib', 'gib', 'tib'],
};

export const unitOptions = (system: string) =>
  (UNITS[system] ?? []).map((code) => ({ value: code, label: code }));

export const ENTITY_TYPES = [
  'product',
  'product_variant',
  'category',
  'collection',
  'page',
  'brand',
] as const;
