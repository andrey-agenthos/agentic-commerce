// F19 message templates and their versions (slice F19.9). Spec: F19 §5.17, §5.18, §8.12.1.
// Differences from the spec tables, recorded in F19 §16.1:
// - `message_template_version.published_by` is `published_by_type`/`published_by_id` (01 §4 actor
//   columns); `compiled` stays null until the visual builder (F19.10) stores compiled HTML.
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import {
  environmentId,
  standardColumns,
  tenantIsolation,
  timestamptz,
  type ActorType,
} from '../columns.js';
import { environment } from './tenancy.js';

type Json = Record<string, unknown>;

export const TEMPLATE_KINDS = ['message', 'layout', 'snippet'] as const;
export type TemplateKind = (typeof TEMPLATE_KINDS)[number];
export const TEMPLATE_CHANNELS = [
  'email',
  'sms',
  'push',
  'in_app',
  'whatsapp',
  'viber',
  'webhook',
] as const;
export type TemplateChannel = (typeof TEMPLATE_CHANNELS)[number];
export const TEMPLATE_CATEGORIES = ['marketing', 'transactional'] as const;
export type TemplateCategory = (typeof TEMPLATE_CATEGORIES)[number];
export const TEMPLATE_EDITORS = ['visual', 'code', 'plain'] as const;
export type TemplateEditor = (typeof TEMPLATE_EDITORS)[number];
export const TEMPLATE_VERSION_STATUSES = ['draft', 'published', 'archived'] as const;
export type TemplateVersionStatus = (typeof TEMPLATE_VERSION_STATUSES)[number];

/** `message_template.usage` (§5.17): where the template is used; filled by F19.11+ consumers. */
export type TemplateUsage = {
  journeys?: { id: string; node_id: string }[];
  broadcasts?: string[];
  notifications?: string[];
};

/** `message_template_version.lint` (§5.18). */
export type TemplateLintFinding = {
  code: string;
  locale: string | null;
  field: string | null;
  message: string;
  message_key: string;
  details?: Json;
};
export type TemplateLint = { errors: TemplateLintFinding[]; warnings: TemplateLintFinding[] };

// ---------------------------------------------------------------------------------------------
// §5.17 message_template (tpl)

export const messageTemplate = pgTable(
  'message_template',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    key: text('key').notNull(),
    name: text('name').notNull(),
    kind: text('kind', { enum: TEMPLATE_KINDS }).notNull().default('message'),
    channel: text('channel', { enum: TEMPLATE_CHANNELS }).notNull(),
    category: text('category', { enum: TEMPLATE_CATEGORIES }).notNull().default('marketing'),
    editor: text('editor', { enum: TEMPLATE_EDITORS }).notNull().default('visual'),
    layout_template_id: uuid('layout_template_id').references(
      (): AnyPgColumn => messageTemplate.id,
      { onDelete: 'set null' },
    ),
    published_version_id: uuid('published_version_id').references(
      (): AnyPgColumn => messageTemplateVersion.id,
      { onDelete: 'set null' },
    ),
    draft_version_id: uuid('draft_version_id').references(
      (): AnyPgColumn => messageTemplateVersion.id,
      { onDelete: 'set null' },
    ),
    is_system: boolean('is_system').notNull().default(false),
    system_key: text('system_key'),
    description: text('description'),
    folder: text('folder'),
    tags: text('tags')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    usage: jsonb('usage').$type<TemplateUsage>().notNull().default({}),
    archived_at: timestamptz('archived_at'),
  },
  (t) => [
    tenantIsolation('environment'),
    uniqueIndex('ux_message_template_key').on(t.environment_id, t.key),
    index('ix_message_template_channel').on(t.environment_id, t.channel, t.kind),
    index('ix_message_template_system').on(t.environment_id, t.system_key),
    check('message_template_key', sql`${t.key} ~ '^[a-z0-9][a-z0-9_-]{0,99}$'`),
    check('message_template_name', sql`char_length(${t.name}) BETWEEN 1 AND 120`),
    check('message_template_description', sql`char_length(${t.description}) <= 500`),
    check('message_template_kind_channel', sql`${t.kind} = 'message' OR ${t.channel} = 'email'`),
  ],
);
export type MessageTemplateRow = typeof messageTemplate.$inferSelect;

// ---------------------------------------------------------------------------------------------
// §5.18 message_template_version

export const messageTemplateVersion = pgTable(
  'message_template_version',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    template_id: uuid('template_id')
      .notNull()
      .references(() => messageTemplate.id, { onDelete: 'cascade' }),
    version_number: integer('version_number').notNull(),
    status: text('status', { enum: TEMPLATE_VERSION_STATUSES }).notNull().default('draft'),
    default_locale: text('default_locale').notNull(),
    /** `{ "<locale>": Content }` (§5.18.1). */
    contents: jsonb('contents').$type<Record<string, Json>>().notNull(),
    required_objects: text('required_objects')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    variables_used: text('variables_used')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    compiled: jsonb('compiled').$type<Json>(),
    lint: jsonb('lint').$type<TemplateLint>().notNull().default({ errors: [], warnings: [] }),
    change_note: text('change_note'),
    published_at: timestamptz('published_at'),
    published_by_type: text('published_by_type').$type<ActorType>(),
    published_by_id: uuid('published_by_id'),
  },
  (t) => [
    tenantIsolation('environment'),
    uniqueIndex('ux_message_template_version_number').on(t.template_id, t.version_number),
    index('ix_message_template_version_template').on(t.environment_id, t.template_id, t.status),
    check('message_template_version_change_note', sql`char_length(${t.change_note}) <= 500`),
  ],
);
export type MessageTemplateVersionRow = typeof messageTemplateVersion.$inferSelect;
