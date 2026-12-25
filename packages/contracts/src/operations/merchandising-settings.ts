// F11 §5.14 merchandising settings (slice F11.18, part 1): `merchandising_settings.get` and
// `.update` over the sections the built engine reads (reason labels, blend weights, co-purchase,
// co-view, feedback, cart nudges, the recommendation cache TTL), with their event. A missing row means the
// defaults below. Relation types, AI, attribution, post-purchase and the request log
// sample rate join when the slices that read them are built (spec F11 "F11.18 as built").
// Handlers: apps/api/src/merchandising/settings.handlers.ts.
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { RELATION_REASON_CODE_VALUES } from './merchandising-relation.js';
import { registry } from './registry.js';

export const ORIGIN_WEIGHT_KEYS = [
  'manual',
  'rule',
  'copurchase',
  'llm',
  'embedding_similarity',
  'coview',
] as const;

const Weight = z.number().min(0).max(1);
const Days = z.number().int().min(1).max(3650);

export const ReasonLabelsSchema = z.partialRecord(
  z.enum(RELATION_REASON_CODE_VALUES),
  z.record(z.string().min(2).max(35), z.string().min(1).max(200)),
);
export const OriginWeightsSchema = z.object(
  Object.fromEntries(ORIGIN_WEIGHT_KEYS.map((key) => [key, Weight])) as Record<
    (typeof ORIGIN_WEIGHT_KEYS)[number],
    typeof Weight
  >,
);
export const CopurchaseSettingsSchema = z.object({
  window_days: Days,
  recent_window_days: Days,
  /** 0 = no decay. */
  half_life_days: z.number().int().min(0).max(3650),
  min_pair_orders: z.number().int().min(1).max(1000),
  min_confidence: Weight,
  min_lift: z.number().min(0).max(100),
  max_basket_size: z.number().int().min(2).max(500),
  /** 0 = every order is its own basket. */
  merge_customer_orders_hours: z.number().int().min(0).max(720),
  top_k: z.number().int().min(1).max(200),
  auto_status: z.enum(['active', 'suggested']),
  schedule: z.enum(['daily', 'weekly', 'manual']),
});
export const CoviewSettingsSchema = z.object({
  enabled: z.boolean(),
  window_days: Days,
  session_gap_minutes: z.number().int().min(1).max(1440),
  max_views_per_session: z.number().int().min(2).max(1000),
  min_pair_sessions: z.number().int().min(1).max(1000),
  auto_status: z.enum(['active', 'suggested']),
});
/** §8.7.1: hold back the edges of a source and category pair people mostly reject. */
export const FeedbackSettingsSchema = z.object({
  adaptive_thresholds: z.boolean(),
  /** Decisions a pair of categories needs before it counts. */
  min_decisions: z.number().int().min(5).max(200),
});
export const CartNudgesSettingsSchema = z.object({
  enabled: z.boolean(),
  filler_price_slack: z.number().min(1).max(10),
  max_fillers: z.number().int().min(1).max(24),
});

export const MERCHANDISING_SETTINGS_SECTIONS = [
  'reason_labels',
  'origin_weights',
  'copurchase',
  'coview',
  'feedback',
  'cart_nudges',
  'default_cache_ttl_seconds',
] as const;
export type MerchandisingSettingsSection = (typeof MERCHANDISING_SETTINGS_SECTIONS)[number];

export const EffectiveMerchandisingSettingsSchema = z.object({
  reason_labels: ReasonLabelsSchema,
  origin_weights: OriginWeightsSchema,
  copurchase: CopurchaseSettingsSchema,
  coview: CoviewSettingsSchema,
  feedback: FeedbackSettingsSchema,
  cart_nudges: CartNudgesSettingsSchema,
  default_cache_ttl_seconds: z.number().int().min(0).max(86_400),
});
export type EffectiveMerchandisingSettings = z.infer<typeof EffectiveMerchandisingSettingsSchema>;

/** §5.14 defaults (also what the engine reads while the environment has no row). */
export const DEFAULT_MERCHANDISING_SETTINGS: EffectiveMerchandisingSettings = {
  reason_labels: {},
  origin_weights: {
    manual: 1,
    rule: 0.85,
    copurchase: 0.75,
    llm: 0.6,
    embedding_similarity: 0.4,
    coview: 0.35,
  },
  copurchase: {
    window_days: 365,
    recent_window_days: 30,
    half_life_days: 90,
    min_pair_orders: 3,
    min_confidence: 0.02,
    min_lift: 1.5,
    max_basket_size: 50,
    merge_customer_orders_hours: 24,
    top_k: 50,
    auto_status: 'active',
    schedule: 'daily',
  },
  coview: {
    enabled: true,
    window_days: 60,
    session_gap_minutes: 30,
    max_views_per_session: 50,
    min_pair_sessions: 5,
    auto_status: 'suggested',
  },
  feedback: { adaptive_thresholds: true, min_decisions: 30 },
  cart_nudges: { enabled: true, filler_price_slack: 1.5, max_fillers: 6 },
  default_cache_ttl_seconds: 300,
};

export const MerchandisingSettingsSchema = z.object({
  settings: EffectiveMerchandisingSettingsSchema,
  /** 0 while the environment has no row (every section is the default). */
  version: z.number().int(),
  updated_at: z.iso.datetime().nullable(),
});
export type MerchandisingSettings = z.infer<typeof MerchandisingSettingsSchema>;

export const merchandisingSettingsGet = registry.define({
  name: 'merchandising_settings.get',
  surface: 'admin',
  kind: 'read_action',
  title: 'Get the merchandising settings',
  summary:
    'The merchandising settings of the environment (§5.14) with the defaults filled in: storefront reason labels, blend weights, co-purchase and co-view mining, review feedback, cart nudges and the recommendation cache TTL.',
  input: z.object({}),
  output: MerchandisingSettingsSchema,
  permissions: ['merchandising:read'],
  http: { method: 'GET', path: '/merchandising-settings' },
});

export const merchandisingSettingsUpdate = registry.define({
  name: 'merchandising_settings.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update the merchandising settings',
  summary:
    'Replaces the given sections; a section left out stays as it is. Blend weights apply to the next recommendation, mining settings to the next co-purchase run. `recent_window_days` must not exceed `window_days`.',
  input: z.object({
    expected_version: z.number().int().min(1).optional(),
    reason_labels: ReasonLabelsSchema.optional(),
    origin_weights: OriginWeightsSchema.optional(),
    copurchase: CopurchaseSettingsSchema.optional(),
    coview: CoviewSettingsSchema.optional(),
    feedback: FeedbackSettingsSchema.optional(),
    cart_nudges: CartNudgesSettingsSchema.optional(),
    default_cache_ttl_seconds: z.number().int().min(0).max(86_400).optional(),
  }),
  output: MerchandisingSettingsSchema,
  permissions: ['merchandising:write'],
  http: { method: 'PATCH', path: '/merchandising-settings' },
  supportsExpectedVersion: true,
});

export const merchandisingSettingsUpdated = eventRegistry.define({
  type: 'merchandising.settings.updated',
  emitterModule: 'F11',
  subjectType: 'merchandising_settings',
  description:
    'Merchandising settings of the environment changed; `changes` holds each changed section as [old, new].',
  data: z.object({
    changed_sections: z.array(z.enum(MERCHANDISING_SETTINGS_SECTIONS)),
    version: z.number().int(),
  }),
  sample: { changed_sections: ['origin_weights'], version: 2 },
  requiredPermission: 'merchandising:read',
});
