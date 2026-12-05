// F05 §5.5 `environment_locale`, §9.3 (slice F05.7). `change_default` is F05.14. Handlers: apps/api/src/locales.
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { registry } from './registry.js';

const Locale = z.string().min(2).max(35);

export const EnvironmentLocaleSchema = z.object({
  locale: z.string(),
  is_default: z.boolean(),
  /** The override, or null when the CLDR name applies. */
  display_name: z.string().nullable(),
  /** `display_name` or the CLDR name in English. */
  effective_name: z.string(),
  /** The language's own name (Deutsch), from CLDR. */
  native_name: z.string(),
  fallback_locale: z.string().nullable(),
  is_active: z.boolean(),
  text_direction: z.enum(['ltr', 'rtl']),
  sort_order: z.number().int(),
  used_by_channels: z.array(z.object({ id: z.string(), name: z.string() })),
  /** Percent of translatable fields translated; null until F05.9 reports coverage. */
  coverage: z.number().nullable(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});
export type EnvironmentLocale = z.infer<typeof EnvironmentLocaleSchema>;

export const environmentLocaleList = registry.define({
  name: 'environment_locale.list',
  surface: 'admin',
  kind: 'get',
  title: 'List the languages of the environment',
  summary:
    'The environment locales in picker order with the channels that use them. The default locale is the source of all base columns.',
  input: z.object({}),
  output: z.object({ items: z.array(EnvironmentLocaleSchema) }),
  permissions: ['settings:read'],
  http: { method: 'GET', path: '/environment-locale' },
});

export const environmentLocaleAdd = registry.define({
  name: 'environment_locale.add',
  surface: 'admin',
  kind: 'create',
  title: 'Add a language',
  summary:
    'Enables a language for the environment. The tag must be a known CLDR locale; it is stored in canonical form (`pl-pl` becomes `pl-PL`).',
  input: z.object({
    locale: Locale,
    display_name: z.string().min(1).max(64).nullable().optional(),
    fallback_locale: Locale.nullable().optional(),
    sort_order: z.number().int().min(0).max(100000).optional(),
  }),
  output: EnvironmentLocaleSchema,
  permissions: ['settings:write'],
  http: { path: '/environment-locale' },
});

export const environmentLocaleUpdate = registry.define({
  name: 'environment_locale.update',
  surface: 'admin',
  kind: 'update',
  title: 'Change a language',
  summary:
    'Changes the display name, the explicit fallback, the order or the active flag. The default language cannot be deactivated or given a fallback; change it with environment_locale.change_default.',
  input: z.object({
    locale: Locale,
    display_name: z.string().min(1).max(64).nullable().optional(),
    fallback_locale: Locale.nullable().optional(),
    is_active: z.boolean().optional(),
    sort_order: z.number().int().min(0).max(100000).optional(),
  }),
  output: EnvironmentLocaleSchema,
  permissions: ['settings:write'],
  http: { path: '/environment-locale/{locale}' },
});

export const environmentLocaleRemove = registry.define({
  name: 'environment_locale.remove',
  surface: 'admin',
  kind: 'delete',
  title: 'Remove a language',
  summary:
    'Removes a language that no channel uses and that is not the default. Languages that fall back to it lose that fallback.',
  input: z.object({ locale: Locale }),
  output: z.object({ ok: z.boolean() }),
  permissions: ['settings:write'],
  http: { path: '/environment-locale/{locale}' },
  destructive: true,
});

export const environmentLocaleChangeDefault = registry.define({
  name: 'environment_locale.change_default',
  surface: 'admin',
  kind: 'action',
  title: 'Change the default language',
  summary:
    'Makes another language the source language: the base values of every translatable entity and the translations in the new language swap places, in one transaction. Refused when the new language covers less than 95 % of the key entity types, unless `force` is set.',
  input: z.object({
    locale: Locale,
    force: z.boolean().optional(),
    /** Rewrite the source hash of the other translations so they do not turn outdated. */
    mark_existing_up_to_date: z.boolean().optional(),
  }),
  output: z.object({
    /** F23 bulk operations track this once they exist; the swap completes within the request. */
    bulk_operation_id: z.string().nullable(),
    status: z.literal('completed'),
    from: z.string(),
    to: z.string(),
    swapped: z.record(z.string(), z.number().int()),
  }),
  permissions: ['settings:write', 'translations:write'],
  http: { path: '/environment-locale/{locale}/change-default' },
  destructive: true,
});

const EVENT = {
  emitterModule: 'F05',
  subjectType: 'environment_locale',
  requiredPermission: 'settings:read',
};
const LOCALE_SAMPLE = {
  locale: 'de-DE',
  is_default: false,
  display_name: null,
  effective_name: 'German (Germany)',
  native_name: 'Deutsch (Deutschland)',
  fallback_locale: null,
  is_active: true,
  text_direction: 'ltr' as const,
  sort_order: 1,
  used_by_channels: [],
  coverage: null,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
};

export const environmentLocaleAdded = eventRegistry.define({
  type: 'environment_locale.added',
  ...EVENT,
  description: 'A language was enabled for the environment.',
  data: EnvironmentLocaleSchema,
  sample: LOCALE_SAMPLE,
});
export const environmentLocaleUpdated = eventRegistry.define({
  type: 'environment_locale.updated',
  ...EVENT,
  description: 'A language changed: name, fallback, order or active flag.',
  data: EnvironmentLocaleSchema,
  sample: LOCALE_SAMPLE,
});
export const environmentLocaleRemoved = eventRegistry.define({
  type: 'environment_locale.removed',
  ...EVENT,
  description: 'A language was removed from the environment.',
  data: z.object({ locale: z.string() }),
  sample: { locale: 'de-DE' },
});

export const environmentLocaleDefaultChanged = eventRegistry.define({
  type: 'environment_locale.default_changed',
  ...EVENT,
  description:
    'The default (source) language changed and the base values of the translatable entities were swapped.',
  data: z.object({
    from: z.string(),
    to: z.string(),
    swapped: z.record(z.string(), z.number().int()),
  }),
  sample: { from: 'en', to: 'de-DE', swapped: { attribute: 12 } },
});
