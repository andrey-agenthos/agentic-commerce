/**
 * The translatable entity registry of F05 §8.6.1. Each module's translation table is registered
 * here by name; the generic `translation.*` operations read and write them with SQL, so a module
 * adds an entity by adding one entry (never an endpoint). Every identifier below is a constant
 * of this file, never user input.
 */
export type TranslatableField = {
  name: string;
  maxLength: number;
  /** A format the value must match (localized slugs); `INVALID_FORMAT` otherwise. */
  pattern?: RegExp;
  /** The unique index of the translation table on this field, reported as `UNIQUE`. */
  uniqueIndex?: string;
};

export type TranslatableEntity = {
  entityType: string;
  /** Public id prefix of the entity; null for the singleton `store_settings`. */
  prefix: string | null;
  sourceTable: string;
  sourceId: string;
  translationTable: string;
  /** The column of the translation table that points at the entity. */
  translationId: string;
  /** The primary key of the translation table, for `on conflict`. */
  conflict: string[];
  fields: TranslatableField[];
  readPermission: string;
  displayField: string;
  /** SQL condition that hides soft-deleted source rows. */
  liveCondition?: string;
  hasUpdatedBy: boolean;
  adminUrl: (publicId: string) => string | null;
};

export const STORE_SETTINGS_ID = 'store_settings';

const plain = (name: string, maxLength: number): TranslatableField => ({ name, maxLength });
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export const TRANSLATABLE_ENTITIES: readonly TranslatableEntity[] = [
  {
    entityType: 'attribute',
    prefix: 'atr',
    sourceTable: 'attribute',
    sourceId: 'id',
    translationTable: 'attribute_translation',
    translationId: 'attribute_id',
    conflict: ['attribute_id', 'locale'],
    fields: [
      plain('name', 255),
      plain('help_text', 500),
      plain('placeholder', 255),
      plain('unit_label', 32),
    ],
    readPermission: 'attributes:read',
    displayField: 'name',
    hasUpdatedBy: false,
    adminUrl: (id) => `/attributes/${id}`,
  },
  {
    entityType: 'attribute_group',
    prefix: 'atg',
    sourceTable: 'attribute_group',
    sourceId: 'id',
    translationTable: 'attribute_group_translation',
    translationId: 'attribute_group_id',
    conflict: ['attribute_group_id', 'locale'],
    fields: [plain('name', 100), plain('description', 500)],
    readPermission: 'attributes:read',
    displayField: 'name',
    hasUpdatedBy: false,
    adminUrl: () => null,
  },
  {
    entityType: 'attribute_value',
    prefix: 'atv',
    sourceTable: 'attribute_value',
    sourceId: 'id',
    translationTable: 'attribute_value_translation',
    translationId: 'attribute_value_id',
    conflict: ['attribute_value_id', 'locale'],
    // `rich_text` joins once the F21 rich text editor is wired into the translation editor.
    fields: [plain('name', 255), plain('plain_text', 5000)],
    readPermission: 'attributes:read',
    displayField: 'name',
    hasUpdatedBy: false,
    adminUrl: () => null,
  },
  {
    entityType: 'asset',
    prefix: 'ast',
    sourceTable: 'asset',
    sourceId: 'id',
    translationTable: 'asset_translation',
    translationId: 'asset_id',
    conflict: ['environment_id', 'asset_id', 'locale'],
    fields: [
      plain('alt', 512),
      plain('title', 255),
      plain('caption', 1000),
      plain('description', 5000),
    ],
    readPermission: 'assets:read',
    displayField: 'name',
    liveCondition: 's.deleted_at is null',
    hasUpdatedBy: true,
    adminUrl: (id) => `/media/${id}`,
  },
  {
    entityType: 'store_settings',
    prefix: null,
    sourceTable: 'store_settings',
    sourceId: 'environment_id',
    translationTable: 'store_settings_translation',
    translationId: 'environment_id',
    conflict: ['environment_id', 'locale'],
    fields: [
      plain('store_description', 500),
      plain('header_text', 200),
      plain('support_hours', 200),
      plain('sender_name', 100),
      plain('email_footer_text', 1000),
      plain('maintenance_message', 500),
    ],
    readPermission: 'settings:read',
    displayField: 'store_name',
    hasUpdatedBy: true,
    adminUrl: () => '/settings/general',
  },
  // F07.17: products, variants and product media. The rich text `description` joins with the F21
  // editor, like `attribute_value.rich_text`.
  {
    entityType: 'product',
    prefix: 'prd',
    sourceTable: 'product',
    sourceId: 'id',
    translationTable: 'product_translation',
    translationId: 'product_id',
    conflict: ['product_id', 'locale'],
    fields: [
      plain('name', 250),
      { name: 'slug', maxLength: 255, pattern: SLUG, uniqueIndex: 'ux_product_translation_slug' },
      plain('short_description', 500),
      plain('seo_title', 70),
      plain('seo_description', 300),
    ],
    readPermission: 'products:read',
    displayField: 'name',
    liveCondition: 's.deleted_at is null',
    hasUpdatedBy: true,
    adminUrl: (id) => `/products/${id}`,
  },
  {
    entityType: 'product_variant',
    prefix: 'var',
    sourceTable: 'product_variant',
    sourceId: 'id',
    translationTable: 'product_variant_translation',
    translationId: 'variant_id',
    conflict: ['variant_id', 'locale'],
    fields: [plain('name', 250)],
    readPermission: 'products:read',
    displayField: 'name',
    liveCondition: 's.deleted_at is null',
    hasUpdatedBy: true,
    adminUrl: () => null,
  },
  {
    entityType: 'product_media',
    prefix: 'pmd',
    sourceTable: 'product_media',
    sourceId: 'id',
    translationTable: 'product_media_translation',
    translationId: 'product_media_id',
    conflict: ['product_media_id', 'locale'],
    fields: [plain('alt', 250), plain('caption', 500)],
    readPermission: 'products:read',
    displayField: 'alt',
    hasUpdatedBy: true,
    adminUrl: () => null,
  },
  // F20: the shopper-facing texts of the loyalty and referral programs.
  {
    entityType: 'loyalty_program',
    prefix: 'lpg',
    sourceTable: 'loyalty_program',
    sourceId: 'id',
    translationTable: 'loyalty_program_translation',
    translationId: 'program_id',
    conflict: ['program_id', 'locale'],
    fields: [plain('name', 120), plain('points_name', 32), plain('points_name_singular', 32)],
    readPermission: 'loyalty:read',
    displayField: 'name',
    liveCondition: `s.status <> 'archived'`,
    hasUpdatedBy: false,
    adminUrl: () => '/loyalty',
  },
  {
    entityType: 'loyalty_tier',
    prefix: 'ltr',
    sourceTable: 'loyalty_tier',
    sourceId: 'id',
    translationTable: 'loyalty_tier_translation',
    translationId: 'tier_id',
    conflict: ['tier_id', 'locale'],
    fields: [plain('name', 64), plain('description', 1000)],
    readPermission: 'loyalty:read',
    displayField: 'name',
    liveCondition: `s.status = 'active'`,
    hasUpdatedBy: false,
    adminUrl: () => '/loyalty',
  },
  {
    entityType: 'loyalty_earn_rule',
    prefix: 'ler',
    sourceTable: 'loyalty_earn_rule',
    sourceId: 'id',
    translationTable: 'loyalty_earn_rule_translation',
    translationId: 'earn_rule_id',
    conflict: ['earn_rule_id', 'locale'],
    fields: [plain('name', 120), plain('description', 500)],
    readPermission: 'loyalty:read',
    displayField: 'name',
    liveCondition: 's.is_active and not s.is_system and s.show_in_storefront',
    hasUpdatedBy: false,
    adminUrl: () => '/loyalty',
  },
  {
    entityType: 'loyalty_reward',
    prefix: 'lrw',
    sourceTable: 'loyalty_reward',
    sourceId: 'id',
    translationTable: 'loyalty_reward_translation',
    translationId: 'reward_id',
    conflict: ['reward_id', 'locale'],
    fields: [plain('name', 120), plain('description', 1000)],
    readPermission: 'loyalty:read',
    displayField: 'name',
    liveCondition: `s.status <> 'archived'`,
    hasUpdatedBy: false,
    adminUrl: () => '/loyalty',
  },
  {
    entityType: 'referral_program',
    prefix: 'rfp',
    sourceTable: 'referral_program',
    sourceId: 'id',
    translationTable: 'referral_program_translation',
    translationId: 'referral_program_id',
    conflict: ['referral_program_id', 'locale'],
    fields: [plain('share_message', 500)],
    readPermission: 'referrals:read',
    displayField: 'share_message',
    liveCondition: `s.status <> 'archived'`,
    hasUpdatedBy: false,
    adminUrl: () => '/loyalty',
  },
];

export function translatableEntity(entityType: string): TranslatableEntity | undefined {
  return TRANSLATABLE_ENTITIES.find((entry) => entry.entityType === entityType);
}
