import { sql } from 'drizzle-orm';
import { char, check, index, pgTable, primaryKey, text, uuid } from 'drizzle-orm/pg-core';
import { environmentId, tenantIsolation, timestamptz, type ActorType } from '../columns.js';
import { environment } from './tenancy.js';

// F05 §5.6, slice F05.9. The translation table of the singleton `store_settings`; the module
// translation tables (attribute, asset, ...) belong to their modules and are read through the
// translatable entity registry in apps/api/src/translations.

export const STORE_SETTINGS_TRANSLATED_BY = ['human', 'machine'] as const;
export const STORE_SETTINGS_TRANSLATION_STATUSES = ['draft', 'published'] as const;

export const storeSettingsTranslation = pgTable(
  'store_settings_translation',
  {
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    locale: text('locale').notNull(),
    store_description: text('store_description'),
    header_text: text('header_text'),
    support_hours: text('support_hours'),
    sender_name: text('sender_name'),
    email_footer_text: text('email_footer_text'),
    maintenance_message: text('maintenance_message'),
    translated_by: text('translated_by', { enum: STORE_SETTINGS_TRANSLATED_BY })
      .notNull()
      .default('human'),
    status: text('status', { enum: STORE_SETTINGS_TRANSLATION_STATUSES })
      .notNull()
      .default('draft'),
    source_hash: char('source_hash', { length: 64 }).notNull(),
    updated_at: timestamptz('updated_at').notNull().defaultNow(),
    updated_by_type: text('updated_by_type').$type<ActorType>(),
    updated_by_id: uuid('updated_by_id'),
  },
  (t) => [
    tenantIsolation('environment'),
    primaryKey({ columns: [t.environment_id, t.locale] }),
    index('ix_store_settings_translation_locale').on(t.environment_id, t.locale, t.status),
    check(
      'store_settings_translation_lengths',
      sql`(${t.store_description} is null or char_length(${t.store_description}) <= 500) and (${t.header_text} is null or char_length(${t.header_text}) <= 200) and (${t.support_hours} is null or char_length(${t.support_hours}) <= 200) and (${t.sender_name} is null or char_length(${t.sender_name}) <= 100) and (${t.email_footer_text} is null or char_length(${t.email_footer_text}) <= 1000) and (${t.maintenance_message} is null or char_length(${t.maintenance_message}) <= 500)`,
    ),
    check(
      'store_settings_translation_enums',
      sql`${t.translated_by} in ('human', 'machine') and ${t.status} in ('draft', 'published')`,
    ),
  ],
);
