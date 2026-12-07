// F27 §8.1–8.3: the definition set (what `layouts push` sends) and the layout document.

export const TARGET_TYPES = [
  'home',
  'custom',
  'product',
  'category',
  'collection',
  'brand',
  'page',
] as const;
export type TargetType = (typeof TARGET_TYPES)[number];

export const ZONE_MODES = ['open', 'content_only', 'fixed'] as const;
export type ZoneMode = (typeof ZONE_MODES)[number];

export const ON_UNAVAILABLE = ['hide_block', 'keep_empty'] as const;

/** Locale → text. Developer content (§8.1), not an F26 message. */
export type Label = Record<string, string>;

export const FIELD_TYPES = [
  'text',
  'rich_text',
  'number',
  'boolean',
  'select',
  'date_time',
  'asset',
  'link',
  'product',
  'product_list',
  'category',
  'collection',
  'brand',
  'page',
  'list',
] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

/** A field spec as pushed. Type-specific options are read by `fields.ts`; unknown ones are rejected at push. */
export type FieldSpec = { type: FieldType } & Record<string, unknown>;

export type BlockDefinition = {
  label?: Label;
  help?: Label;
  fields?: Record<string, FieldSpec>;
  on_unavailable?: (typeof ON_UNAVAILABLE)[number];
  deprecated?: boolean;
};

export type SlotDefinition = { accepts: string[]; required?: boolean };

export type LayoutOptionDefinition = {
  label?: Label;
  help?: Label;
  areas: { desktop: string[]; tablet?: string[]; mobile?: string[] };
  slots: Record<string, SlotDefinition>;
  deprecated?: boolean;
};

export type SectionDefinition = {
  label?: Label;
  help?: Label;
  fields?: Record<string, FieldSpec>;
  variants?: string[];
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
  accepts?: string[];
  min?: number;
  max?: number;
  mode?: ZoneMode;
  default?: ZoneDefaultSection[];
};

export type TemplateDefinition = {
  label?: Label;
  help?: Label;
  targets: TargetType[];
  custom_keys?: string[];
  zones: ZoneDefinition[];
  deprecated?: boolean;
};

export type Definitions = {
  format: 1;
  blocks: Record<string, BlockDefinition>;
  sections: Record<string, SectionDefinition>;
  templates: Record<string, TemplateDefinition>;
};

/** A problem with a JSON path; `code` is an F27 §9 domain code or a standard one. */
export type Issue = { code: string; path: string; details?: Record<string, unknown> };

// ---- layout document (§8.3) ----

export type BlockNode = { id: string; type: string; fields: Record<string, unknown> };
export type SectionNode = {
  id: string;
  type: string;
  layout: string;
  variant?: string | null;
  fields: Record<string, unknown>;
  slots: Record<string, BlockNode>;
  unplaced?: BlockNode[];
};
export type LayoutDocument = { format: 1; zones: Record<string, SectionNode[]> };

/** Limits of BR-F27-01 and §8.4. */
export const LIMITS = {
  templates: 50,
  sections: 100,
  blocks: 200,
  layoutOptions: 8,
  slots: 12,
  zones: 10,
  fields: 40,
  variants: 8,
  definitionsBytes: 1024 * 1024,
  labelChars: 64,
  helpChars: 200,
  documentBytes: 512 * 1024,
  documentNodes: 300,
  sectionsPerZone: 30,
  textMax: 2000,
  richTextBytes: 64 * 1024,
  selectOptions: 50,
  listMax: 50,
  productListMax: 24,
} as const;

export const KEY_PATTERN = /^[a-z][a-z0-9_]{0,47}$/;
export const LAYOUT_KEY_PATTERN = /^[a-z0-9][a-z0-9_+]{0,47}$/;
export const NODE_ID_PATTERN = /^[0-9A-Za-z]{10}$/;
