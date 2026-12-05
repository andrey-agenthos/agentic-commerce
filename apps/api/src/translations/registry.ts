/**
 * The translatable entity registry of F05 §8.6.1. Each module's translation table is registered
 * here by name; the generic `translation.*` operations read and write them with SQL, so a module
 * adds an entity by adding one entry (never an endpoint). Every identifier below is a constant
 * of this file, never user input.
 */
export type TranslatableField = { name: string; maxLength: number };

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
];

export function translatableEntity(entityType: string): TranslatableEntity | undefined {
  return TRANSLATABLE_ENTITIES.find((entry) => entry.entityType === entityType);
}
