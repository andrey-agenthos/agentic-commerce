import { z } from 'zod';

// F25 §5.2.1 (slice F25.5): the catalog of UI preference keys. The table `user_preference` holds
// the environment-scoped keys (E); the global and organization-scoped keys (theme, last context,
// organization alerts) belong to a later table because an E table cannot hold rows without an
// environment (06 TN-02, F25 doc §5.2 note).

const Locale = z.string().min(2).max(35);

const PinnedItem = z.object({
  type: z.enum(['route', 'saved_view', 'entity']),
  ref: z.string().min(1).max(300),
  label: z.string().min(1).max(120),
});
const RecentItem = z.object({
  entity_type: z.string().min(1).max(60),
  entity_id: z.string().min(1).max(100),
  label: z.string().min(1).max(160),
  route: z.string().min(1).max(500),
  visited_at: z.iso.datetime(),
});

export const ChannelFilterPreferenceSchema = z.object({
  mode: z.enum(['all', 'selected']),
  /** Slugs, so a selection survives a switch of environment (F25 12.3). */
  channel_slugs: z.array(z.string().min(1).max(100)).max(100),
});

export const ListPreferenceSchema = z.object({
  default_view_id: z.string().max(100).nullish(),
  columns: z.array(z.string().max(100)).max(100).optional(),
  page_size: z.number().int().min(10).max(250).optional(),
  density: z.enum(['comfortable', 'compact']).optional(),
  pinned_view_ids: z.array(z.string().max(100)).max(50).optional(),
});

/** Exact keys of the E scope. `lists.<resource_key>` is matched by prefix, see `preferenceSchema`. */
export const ENVIRONMENT_PREFERENCES = {
  'nav.pinned': { schema: z.array(PinnedItem).max(20), fallback: [] },
  'nav.recent': { schema: z.array(RecentItem).max(20), fallback: [] },
  'nav.collapsed_sections': { schema: z.array(z.string().max(100)).max(100), fallback: [] },
  'search.recent_queries': { schema: z.array(z.string().min(1).max(200)).max(10), fallback: [] },
  'context.channel_filter': {
    schema: ChannelFilterPreferenceSchema,
    fallback: { mode: 'all', channel_slugs: [] },
  },
  'home.setup_guide': {
    schema: z.object({
      dismissed: z.boolean().optional(),
      skipped_tasks: z.array(z.string().max(100)).max(100).optional(),
      collapsed: z.boolean().optional(),
    }),
    fallback: {},
  },
  'explainers.dismissed': { schema: z.array(z.string().max(100)).max(300), fallback: [] },
  'editor.content_locale': { schema: Locale, fallback: null },
  /** F19 §12.0.2: whether the campaign screens also show ids, names used in code and the code editor. */
  'campaigns.technical_details': { schema: z.boolean(), fallback: false },
  'notifications.inbox': {
    schema: z.object({
      filter: z.enum(['all', 'unread', 'mentions']),
      show_archived: z.boolean().optional(),
    }),
    fallback: { filter: 'unread' },
  },
  /** F06 §12.4.1: attribute group cards of the renderer the user collapsed or expanded (group id → collapsed). */
  'attributes.collapsed_groups': {
    schema: z.record(z.string().max(100), z.boolean()),
    fallback: {},
  },
  /** F09 §12.5: the last assets the user picked or uploaded in the asset picker, newest first. */
  'media.picker_recent': {
    schema: z.array(z.string().regex(/^ast_[0-9A-Za-z]{22}$/)).max(50),
    fallback: [],
  },
  'jobs.tracker': {
    schema: z.object({ show_finished_hours: z.number().int().min(1).max(720) }),
    fallback: { show_finished_hours: 24 },
  },
} as const;

export type EnvironmentPreferenceKey = keyof typeof ENVIRONMENT_PREFERENCES;

const LIST_KEY = /^lists\.[a-z][a-z0-9_]{0,60}$/;

/** The globally scoped keys of the catalog, which this table does not store yet. */
const OTHER_SCOPE_KEYS = [
  /^ui\./,
  /^nav\.last_/,
  /^assistant\./,
  /^notifications\.org_alerts$/,
] as const;

export type PreferenceLookup =
  | { kind: 'environment'; schema: z.ZodType; fallback: unknown }
  | { kind: 'other_scope' }
  | { kind: 'unknown' };

/** How a key is handled: its schema and default, a key of another scope, or not in the catalog. */
export function preferenceSchema(key: string): PreferenceLookup {
  if (LIST_KEY.test(key)) {
    return { kind: 'environment', schema: ListPreferenceSchema, fallback: null };
  }
  if (Object.hasOwn(ENVIRONMENT_PREFERENCES, key)) {
    const entry = ENVIRONMENT_PREFERENCES[key as EnvironmentPreferenceKey];
    return { kind: 'environment', schema: entry.schema, fallback: entry.fallback };
  }
  if (OTHER_SCOPE_KEYS.some((pattern) => pattern.test(key))) return { kind: 'other_scope' };
  return { kind: 'unknown' };
}

/** Keys the dashboard asks for with a `lists.*` style prefix. */
export function matchesKeyPattern(pattern: string, key: string): boolean {
  return pattern.endsWith('.*') ? key.startsWith(pattern.slice(0, -1)) : pattern === key;
}

export const PREFERENCE_MAX_VALUE_BYTES = 16 * 1024;
export const PREFERENCE_MAX_KEYS = 300;
