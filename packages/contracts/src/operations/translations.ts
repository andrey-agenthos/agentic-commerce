// F05 §8.6, §9.3 `translation.*` (slice F05.9): the generic translation API over the translatable
// entity registry. Machine jobs, glossary, export and import are later slices. Handlers:
// apps/api/src/translations.
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { registry } from './registry.js';

const Locale = z.string().min(2).max(35);
const EntityType = z.string().min(1).max(64);
const EntityId = z.string().min(1).max(64);
const Fields = z.record(z.string(), z.string().nullable());

export const TRANSLATION_STATES = ['missing', 'outdated', 'draft', 'published', 'machine'] as const;

export const EntityTranslationSchema = z.object({
  entity_type: z.string(),
  entity_id: z.string(),
  locale: z.string(),
  fields: Fields,
  status: z.enum(['draft', 'published']),
  translated_by: z.enum(['human', 'machine']),
  /** The source changed after this translation was saved (its `source_hash` no longer matches). */
  outdated: z.boolean(),
  updated_at: z.iso.datetime(),
  updated_by: z.string().nullable(),
});
export type EntityTranslation = z.infer<typeof EntityTranslationSchema>;

const Target = z.object({ entity_type: EntityType, entity_id: EntityId, locale: Locale });
const UpsertInput = z.object({
  entity_type: EntityType,
  entity_id: EntityId,
  locale: Locale,
  /** Omitted fields stay as they are; `null` or an empty string clears a field. */
  fields: Fields,
  /** Defaults to `published` for a person's edit. */
  status: z.enum(['draft', 'published']).optional(),
  expected_updated_at: z.iso.datetime().optional(),
});
const Results = z.object({
  results: z.array(
    z.object({
      index: z.number().int(),
      ok: z.boolean(),
      error: z.object({ code: z.string(), message: z.string() }).optional(),
    }),
  ),
});

export const translationGet = registry.define({
  name: 'translation.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get the translations of an entity',
  summary:
    'The source values of the entity in the default language and its translations, drafts included, each with its outdated flag.',
  input: z.object({ entity_type: EntityType, entity_id: EntityId, locale: Locale.optional() }),
  output: z.object({
    source: Fields,
    source_hash: z.string(),
    /** The maximum length of each translatable field. */
    field_limits: z.record(z.string(), z.number().int()),
    display_name: z.string(),
    translations: z.array(EntityTranslationSchema),
  }),
  permissions: ['translations:read'],
  http: { method: 'POST', path: '/translation/get' },
});

export const translationList = registry.define({
  name: 'translation.list',
  surface: 'admin',
  kind: 'get',
  title: 'List the entities of a type with their translation state',
  summary:
    'One row per entity of the type for one language: missing, outdated, draft, published or machine translated.',
  input: z.object({
    entity_type: EntityType,
    locale: Locale,
    state: z.enum(TRANSLATION_STATES).optional(),
    ids: z.array(EntityId).max(100).optional(),
    search: z.string().max(200).optional(),
    sort: z.enum(['updated_at', 'name']).default('name'),
    first: z.number().int().min(1).max(200).default(50),
    after: z.string().max(200).optional(),
  }),
  output: z.object({
    items: z.array(
      z.object({
        entity_id: z.string(),
        display_name: z.string(),
        admin_url: z.string().nullable(),
        source: Fields,
        translation: EntityTranslationSchema.nullable(),
        state: z.enum(TRANSLATION_STATES),
      }),
    ),
    next_cursor: z.string().nullable(),
  }),
  permissions: ['translations:read'],
  http: { method: 'POST', path: '/translation/list' },
});

export const translationUpsert = registry.define({
  name: 'translation.upsert',
  surface: 'admin',
  kind: 'update',
  title: 'Save a translation',
  summary:
    'Creates or updates the translation of an entity in one language. Publishing needs `translations:publish`. The row records the source it was written against.',
  input: UpsertInput,
  output: EntityTranslationSchema,
  permissions: ['translations:write'],
  http: { method: 'PUT', path: '/translation' },
});

export const translationBulkUpsert = registry.define({
  name: 'translation.bulk_upsert',
  surface: 'admin',
  kind: 'action',
  title: 'Save many translations',
  summary:
    'Up to 100 upserts. With `reject_all` one failure rolls the whole call back; with `skip_failed` the others are saved.',
  input: z.object({
    items: z.array(UpsertInput).min(1).max(100),
    error_policy: z.enum(['reject_all', 'skip_failed']).default('reject_all'),
  }),
  output: Results,
  permissions: ['translations:write'],
  http: { path: '/translation/bulk-upsert' },
});

export const translationPublish = registry.define({
  name: 'translation.publish',
  surface: 'admin',
  kind: 'action',
  title: 'Publish translations',
  summary: 'Makes draft translations visible to the storefront.',
  input: z.object({ items: z.array(Target).min(1).max(100) }),
  output: Results,
  permissions: ['translations:publish'],
  http: { path: '/translation/publish' },
});

export const translationUnpublish = registry.define({
  name: 'translation.unpublish',
  surface: 'admin',
  kind: 'action',
  title: 'Unpublish translations',
  summary: 'Turns published translations back into drafts; the storefront falls back meanwhile.',
  input: z.object({ items: z.array(Target).min(1).max(100) }),
  output: Results,
  permissions: ['translations:publish'],
  http: { path: '/translation/unpublish' },
});

export const translationDelete = registry.define({
  name: 'translation.delete',
  surface: 'admin',
  kind: 'delete',
  title: 'Delete a translation',
  summary: 'Removes the translation of an entity in one language.',
  input: Target,
  output: z.object({ ok: z.boolean() }),
  permissions: ['translations:write'],
  http: { method: 'POST', path: '/translation/delete' },
  destructive: true,
});

export const translationMarkUpToDate = registry.define({
  name: 'translation.mark_up_to_date',
  surface: 'admin',
  kind: 'action',
  title: 'Mark translations up to date',
  summary:
    'Rewrites the stored source hash without changing any text, for source edits that need no new translation.',
  input: z.object({ items: z.array(Target).min(1).max(100) }),
  output: Results,
  permissions: ['translations:write'],
  http: { path: '/translation/mark-up-to-date' },
});

export const translationCoverage = registry.define({
  name: 'translation.coverage',
  surface: 'admin',
  kind: 'get',
  title: 'Translation coverage',
  summary:
    'Per language and entity type: the translatable fields, those with a published current translation, the outdated and the draft ones.',
  input: z.object({ locale: Locale.optional(), entity_type: EntityType.optional() }),
  output: z.object({
    items: z.array(
      z.object({
        locale: z.string(),
        entity_type: z.string(),
        translatable_fields: z.number().int(),
        translated_fields: z.number().int(),
        outdated_fields: z.number().int(),
        draft_fields: z.number().int(),
        percent: z.number(),
      }),
    ),
  }),
  permissions: ['translations:read'],
  http: { method: 'POST', path: '/translation/coverage' },
});

const EVENT = {
  emitterModule: 'F05',
  subjectType: 'translation',
  requiredPermission: 'translations:read',
};
const EVENT_DATA = z.object({
  entity_type: z.string(),
  entity_id: z.string(),
  locale: z.string(),
  status: z.enum(['draft', 'published']),
  translated_by: z.enum(['human', 'machine']),
  fields_changed: z.array(z.string()),
});
const EVENT_SAMPLE = {
  entity_type: 'attribute',
  entity_id: 'atr_0000000000000000000000',
  locale: 'de-DE',
  status: 'published' as const,
  translated_by: 'human' as const,
  fields_changed: ['name'],
};

export const translationUpdated = eventRegistry.define({
  type: 'translation.updated',
  ...EVENT,
  description: 'A translation was saved. The payload carries field names, not the text.',
  data: EVENT_DATA,
  sample: EVENT_SAMPLE,
});
export const translationPublished = eventRegistry.define({
  type: 'translation.published',
  ...EVENT,
  description: 'A translation became visible to the storefront.',
  data: EVENT_DATA,
  sample: EVENT_SAMPLE,
});
export const translationDeleted = eventRegistry.define({
  type: 'translation.deleted',
  ...EVENT,
  description: 'A translation was deleted.',
  data: z.object({ entity_type: z.string(), entity_id: z.string(), locale: z.string() }),
  sample: { entity_type: 'attribute', entity_id: 'atr_0000000000000000000000', locale: 'de-DE' },
});
