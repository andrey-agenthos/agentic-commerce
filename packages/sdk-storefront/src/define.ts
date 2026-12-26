import type {
  LayoutAssetValue,
  LayoutLinkValue,
  LayoutProductListValue,
  LayoutReference,
} from '@commerce/contracts';

// F27 §8.1–8.2 in code (slice F27.7): `defineBlock`, `defineSection`, `defineTemplate` and
// `defineLayouts` build the definition set that `layouts push` sends, and carry the field specs
// as types so section and block components get typed `fields` (US-F27-01). Pure data: no React,
// no Node; safe in the browser and in React Server Components.

/** Locale → text; must include `en` (§8.1). Developer content, not an F26 message. */
export type Label = { en: string } & Record<string, string>;

type Common = {
  label?: Label;
  help?: Label;
  required?: boolean;
  deprecated?: boolean;
};

export type TextField = Common & {
  type: 'text';
  max?: number;
  multiline?: boolean;
  pattern?: string;
  default?: string;
  translatable?: boolean;
};
export type RichTextField = Common & {
  type: 'rich_text';
  blocks?: readonly string[];
  max_bytes?: number;
  translatable?: boolean;
};
export type NumberField = Common & {
  type: 'number';
  min?: number;
  max?: number;
  step?: number;
  integer?: boolean;
  default?: number;
};
export type BooleanField = Common & { type: 'boolean'; default?: boolean };
export type SelectField = Common & {
  type: 'select';
  options: readonly { value: string; label: Label }[];
  default?: string;
};
export type DateTimeField = Common & { type: 'date_time'; min?: string; max?: string };
export type AssetField = Common & {
  type: 'asset';
  kinds: readonly string[];
  aspect_ratio?: string | readonly string[];
  min_width?: number;
  min_height?: number;
  alt?: 'optional' | 'required';
  translatable?: boolean;
};
/** `label` of a link field is its label mode (§8.2), not the common label map. */
export type LinkField = Omit<Common, 'label'> & {
  type: 'link';
  allow?: readonly ('entity' | 'path' | 'url')[];
  entity_types?: readonly string[];
  label?: 'none' | 'optional' | 'required';
  /** The label of the field in the dashboard. */
  name?: Label;
  label_max?: number;
  translatable?: boolean;
};
export type ProductField = Common & { type: 'product'; allow_variant?: boolean };
export type ProductListField = Common & {
  type: 'product_list';
  sources?: readonly ('manual' | 'collection' | 'category')[];
  min?: number;
  max?: number;
  sorts?: readonly string[];
  exclude_out_of_stock?: boolean;
};
export type EntityField = Common & { type: 'category' | 'collection' | 'brand' };
export type PageField = Common & { type: 'page'; page_types?: readonly string[] };
export type ListField = Common & {
  type: 'list';
  item: Record<string, Exclude<FieldSpec, ListField>>;
  min?: number;
  max?: number;
};

/** The closed set of field types (§8.2, BR-F27-04). */
export type FieldSpec =
  | TextField
  | RichTextField
  | NumberField
  | BooleanField
  | SelectField
  | DateTimeField
  | AssetField
  | LinkField
  | ProductField
  | ProductListField
  | EntityField
  | PageField
  | ListField;

export type FieldSpecs = Record<string, FieldSpec>;

/** The value a field has in a Storefront read (F27 §9.2). */
export type FieldValue<F extends FieldSpec> = F extends TextField
  ? string
  : F extends RichTextField
    ? { blocks: unknown[] }
    : F extends NumberField
      ? number
      : F extends BooleanField
        ? boolean
        : F extends SelectField
          ? F['options'][number]['value']
          : F extends DateTimeField
            ? string
            : F extends AssetField
              ? LayoutAssetValue
              : F extends LinkField
                ? LayoutLinkValue
                : F extends ProductField | EntityField | PageField
                  ? LayoutReference
                  : F extends ProductListField
                    ? LayoutProductListValue
                    : F extends ListField
                      ? ({ id: string } & FieldValues<F['item']>)[]
                      : never;

type RequiredKeys<S extends FieldSpecs> = {
  [K in keyof S]: S[K] extends { required: true } ? K : never;
}[keyof S];

/**
 * The `fields` of a node: required fields are present, others may be missing. A draft can be
 * incomplete only in preview; published content passed the publish checks (BR-F27-16).
 */
export type FieldValues<S extends FieldSpecs> = {
  [K in RequiredKeys<S>]: FieldValue<S[K]>;
} & {
  [K in Exclude<keyof S, RequiredKeys<S>>]?: FieldValue<S[K]>;
};

export type BlockDefinition<S extends FieldSpecs = FieldSpecs> = {
  label?: Label;
  help?: Label;
  fields?: S;
  on_unavailable?: 'hide_block' | 'keep_empty';
  deprecated?: boolean;
};

export type SlotDefinition = { accepts: readonly string[]; required?: boolean };
export type LayoutOptionDefinition = {
  label?: Label;
  help?: Label;
  areas: { desktop: readonly string[]; tablet?: readonly string[]; mobile?: readonly string[] };
  slots: Record<string, SlotDefinition>;
  deprecated?: boolean;
};

export type SectionDefinition<S extends FieldSpecs = FieldSpecs> = {
  label?: Label;
  help?: Label;
  fields?: S;
  variants?: readonly string[];
  default_layout?: string;
  hide_when_empty?: boolean;
  layouts: Record<string, LayoutOptionDefinition>;
  deprecated?: boolean;
};

export type ZoneDefaultSection = {
  type: string;
  layout?: string;
  variant?: string;
  fields?: Record<string, unknown>;
  slots?: Record<string, { type: string; fields?: Record<string, unknown> }>;
};

export type ZoneDefinition = {
  key: string;
  label?: Label;
  help?: Label;
  accepts?: readonly string[];
  min?: number;
  max?: number;
  mode?: 'open' | 'content_only' | 'fixed';
  default?: readonly ZoneDefaultSection[];
};

export type TemplateTarget =
  'home' | 'custom' | 'product' | 'category' | 'collection' | 'brand' | 'page';

export type TemplateDefinition = {
  label?: Label;
  help?: Label;
  targets: readonly TemplateTarget[];
  custom_keys?: readonly string[];
  zones: readonly ZoneDefinition[];
  deprecated?: boolean;
};

/** The definition set of §8.1, as `layouts push` sends it. */
export type DefinitionSet = {
  format: 1;
  blocks: Record<string, BlockDefinition>;
  sections: Record<string, SectionDefinition>;
  templates: Record<string, TemplateDefinition>;
};

/** A block type; `fields` keeps its literal type for `BlockProps<typeof block>`. */
export function defineBlock<const S extends FieldSpecs>(
  definition: BlockDefinition<S>,
): BlockDefinition<S> {
  return definition;
}

/** A section type with its layout options and slots. */
export function defineSection<const S extends FieldSpecs>(
  definition: SectionDefinition<S>,
): SectionDefinition<S> {
  return definition;
}

/** A page template with its zones, in render order (BR-F27-41). */
export function defineTemplate<const T extends TemplateDefinition>(definition: T): T {
  return definition;
}

/** The whole definition set; the keys of each map are the type keys of §8.1. */
export function defineLayouts<
  const B extends Record<string, BlockDefinition>,
  const S extends Record<string, SectionDefinition>,
  const T extends Record<string, TemplateDefinition>,
>(set: {
  blocks: B;
  sections: S;
  templates: T;
}): DefinitionSet & {
  blocks: B;
  sections: S;
  templates: T;
} {
  return { format: 1, ...set };
}

/** The typed `fields` of a block or section definition. */
export type FieldsOf<D> = D extends { fields?: infer S }
  ? S extends FieldSpecs
    ? FieldValues<S>
    : Record<string, never>
  : Record<string, never>;
