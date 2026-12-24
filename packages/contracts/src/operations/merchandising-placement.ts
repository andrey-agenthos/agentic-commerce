// F11 §9.1.4 recommendation placements and their A/B experiments (slice F11.8): placement CRUD
// with translated titles, the experiment lifecycle (§7.4) and the variant assignment (§5.10.3)
// the read path uses. Handlers: apps/api/src/merchandising/placement.handlers.ts.
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { listInput, listOutput } from '../list.js';
import { RELATION_TYPE_VALUES } from './merchandising-relation.js';
import {
  AB_VARIANT_KEY,
  MAX_RECOMMENDATIONS,
  PLACEMENT_CONTEXT_TYPE_VALUES,
  PLACEMENT_SURFACE_VALUES,
  PlacementDiversitySchema,
  PlacementFiltersSchema,
  PlacementStrategySchema,
} from './recommendations.js';
import { registry } from './registry.js';

/** §13 limits: placements per environment. */
export const MAX_PLACEMENTS = 100;
/** Variants of one experiment. */
export const MAX_EXPERIMENT_VARIANTS = 10;
/** §5.10.3 assignment buckets: `murmur3_32(placement_id + ":" + subject) mod 10 000`. */
export const EXPERIMENT_BUCKETS = 10_000;

export const PLACEMENT_STATUS_VALUES = ['active', 'paused'] as const;
export const PLACEMENT_EXPERIMENT_STATUS_VALUES = ['draft', 'running', 'stopped'] as const;
export const PLACEMENT_EXPERIMENT_ASSIGNMENT_VALUES = ['visitor', 'customer', 'session'] as const;
export const PLACEMENT_EXPERIMENT_METRIC_VALUES = [
  'attach_rate',
  'revenue_per_impression',
  'ctr',
  'add_to_cart_rate',
] as const;
export type PlacementSurface = (typeof PLACEMENT_SURFACE_VALUES)[number];
export type PlacementContextType = (typeof PLACEMENT_CONTEXT_TYPE_VALUES)[number];

/**
 * §5.10 the context types a surface accepts (pdp → product, cart/checkout → cart, post_purchase →
 * order, email → order, customer, product or cart); the first is the default. The open surfaces
 * (category, search, home, account, custom) accept any.
 */
export const SURFACE_CONTEXT_TYPES: Record<PlacementSurface, readonly PlacementContextType[]> = {
  pdp: ['product'],
  cart: ['cart'],
  checkout: ['cart'],
  post_purchase: ['order'],
  email: ['order', 'customer', 'product', 'cart'],
  account: ['customer', 'product', 'cart', 'order', 'none'],
  category: ['none', 'product', 'cart', 'customer', 'order'],
  search: ['none', 'product', 'cart', 'customer', 'order'],
  home: ['none', 'product', 'cart', 'customer', 'order'],
  custom: ['product', 'cart', 'order', 'customer', 'none'],
};

const Ref = z.string().min(1).max(100);
const Locale = z.string().regex(/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/);
const Iso = z.iso.datetime();

/** §5.10.3 one variant: its weight (percent) and what it overrides of the placement. */
export const PlacementExperimentVariantSchema = z.object({
  key: z.string().regex(AB_VARIANT_KEY),
  label: z.string().trim().max(80).nullable().default(null),
  weight: z.number().int().min(0).max(100),
  /** The full strategy this variant runs instead of the placement's; null = the placement's. */
  strategy: PlacementStrategySchema.nullable().default(null),
  max_items: z.number().int().min(1).max(MAX_RECOMMENDATIONS).nullable().default(null),
});
export type PlacementExperimentVariant = z.output<typeof PlacementExperimentVariantSchema>;

/** The editable part of an experiment: who is assigned by, the variants and the metric. */
const ExperimentBody = z.object({
  assignment: z.enum(PLACEMENT_EXPERIMENT_ASSIGNMENT_VALUES).default('visitor'),
  variants: z.array(PlacementExperimentVariantSchema).min(2).max(MAX_EXPERIMENT_VARIANTS),
  primary_metric: z.enum(PLACEMENT_EXPERIMENT_METRIC_VALUES).default('attach_rate'),
});

/** Variant keys are unique and the weights sum to 100 (§5.10.3; `INVALID` on `variants` otherwise). */
export const PlacementExperimentInputSchema = ExperimentBody.superRefine((value, context) => {
  const seen = new Set<string>();
  value.variants.forEach((variant, index) => {
    if (seen.has(variant.key)) {
      context.addIssue({ code: 'custom', message: 'duplicate', path: ['variants', index, 'key'] });
    }
    seen.add(variant.key);
  });
  const sum = value.variants.reduce((total, variant) => total + variant.weight, 0);
  if (sum !== 100) {
    context.addIssue({ code: 'custom', message: 'weights_sum_100', path: ['variants'] });
  }
});
export type PlacementExperimentInput = z.input<typeof PlacementExperimentInputSchema>;

/** §5.10.3 the stored experiment with its state (§7.4: draft → running → stopped). */
export const PlacementExperimentSchema = ExperimentBody.extend({
  status: z.enum(PLACEMENT_EXPERIMENT_STATUS_VALUES).default('draft'),
  started_at: Iso.nullable().default(null),
  stopped_at: Iso.nullable().default(null),
  /** The variant judged best (set on stop or promote). */
  winner: z.string().nullable().default(null),
});
export type PlacementExperiment = z.output<typeof PlacementExperimentSchema>;

export const PlacementTranslationSchema = z.object({
  locale: z.string(),
  title: z.string().nullable(),
  subtitle: z.string().nullable(),
  status: z.enum(['draft', 'published']),
  translated_by: z.enum(['human', 'machine']),
  /** The default-language title or subtitle changed since this translation was written. */
  is_outdated: z.boolean(),
});

export const PlacementTranslationInputSchema = z.object({
  locale: Locale,
  title: z.string().trim().max(80).nullable().optional(),
  subtitle: z.string().trim().max(160).nullable().optional(),
  status: z.enum(['draft', 'published']).optional(),
  translated_by: z.enum(['human', 'machine']).optional(),
});

export const PlacementSchema = z.object({
  id: z.string(),
  key: z.string(),
  name: z.string(),
  title: z.string().nullable(),
  subtitle: z.string().nullable(),
  surface: z.enum(PLACEMENT_SURFACE_VALUES),
  context_type: z.enum(PLACEMENT_CONTEXT_TYPE_VALUES),
  status: z.enum(PLACEMENT_STATUS_VALUES),
  relation_types: z.array(z.enum(RELATION_TYPE_VALUES)),
  strategy: PlacementStrategySchema,
  filters: PlacementFiltersSchema,
  diversity: PlacementDiversitySchema,
  min_items: z.number().int(),
  max_items: z.number().int(),
  include_bundle_offers: z.boolean(),
  include_reason_labels: z.boolean(),
  channel_ids: z.array(z.string()),
  experiment: PlacementExperimentSchema.nullable(),
  cache_ttl_seconds: z.number().int(),
  attribution_click_days: z.number().int().nullable(),
  attribution_view_hours: z.number().int().nullable(),
  translations: z.array(PlacementTranslationSchema),
  /** The key is one of the §8.11.1 built-in placements (deleting the row restores the default). */
  built_in: z.boolean(),
  version: z.number().int(),
  created_at: Iso,
  updated_at: Iso,
});
export type Placement = z.infer<typeof PlacementSchema>;

/** The writable fields of a placement (§5.10); `key` is fixed after creation. */
const PlacementBody = {
  key: z.string().regex(/^[a-z0-9_]{2,64}$/),
  name: z.string().trim().min(1).max(120),
  title: z.string().trim().max(80).nullable().optional(),
  subtitle: z.string().trim().max(160).nullable().optional(),
  surface: z.enum(PLACEMENT_SURFACE_VALUES),
  context_type: z.enum(PLACEMENT_CONTEXT_TYPE_VALUES).optional(),
  status: z.enum(PLACEMENT_STATUS_VALUES).optional(),
  relation_types: z.array(z.enum(RELATION_TYPE_VALUES)).min(1).max(20).optional(),
  strategy: PlacementStrategySchema.optional(),
  filters: PlacementFiltersSchema.optional(),
  diversity: PlacementDiversitySchema.optional(),
  min_items: z.number().int().min(0).max(MAX_RECOMMENDATIONS).optional(),
  max_items: z.number().int().min(1).max(MAX_RECOMMENDATIONS).optional(),
  include_bundle_offers: z.boolean().optional(),
  include_reason_labels: z.boolean().optional(),
  channel_ids: z.array(Ref).max(50).optional(),
  /** A new or edited experiment is a draft; null removes it (not while it runs). */
  experiment: PlacementExperimentInputSchema.nullable().optional(),
  cache_ttl_seconds: z.number().int().min(0).max(86_400).optional(),
  attribution_click_days: z.number().int().min(1).max(30).nullable().optional(),
  attribution_view_hours: z.number().int().min(0).max(168).nullable().optional(),
  /** The translated titles; on update the list replaces the stored ones. */
  translations: z.array(PlacementTranslationInputSchema).max(100).optional(),
};
export const PlacementBodySchema = z.object(PlacementBody);
export type PlacementBody = z.input<typeof PlacementBodySchema>;

export const placementList = registry.define({
  name: 'placement.list',
  surface: 'admin',
  kind: 'list',
  title: 'List recommendation placements',
  summary:
    'The placements of the store (their rows; a built-in key without a row answers with its default in `recommendations.get`). Filter by surface and status; sort by key, name or created_at.',
  input: listInput(),
  output: listOutput(PlacementSchema),
  permissions: ['merchandising:read'],
});

export const placementGet = registry.define({
  name: 'placement.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get a recommendation placement',
  summary: 'One placement with its strategy, filters, experiment and translations.',
  input: z.object({ id: Ref }),
  output: PlacementSchema,
  permissions: ['merchandising:read'],
});

export const placementCreate = registry.define({
  name: 'placement.create',
  surface: 'admin',
  kind: 'create',
  title: 'Create a recommendation placement',
  summary:
    "Creates a placement: a storefront slot with its strategy chain (§5.10.1), filters (§5.10.2), diversity caps and item limits. A built-in key (pdp_complete_the_look, cart_fbt, …) starts from its default for the fields not given. The context type must suit the surface; step relation types must be among the placement's; an experiment needs unique variant keys and weights that sum to 100. At most 100 placements per environment. UNIQUE when the key exists.",
  input: PlacementBodySchema,
  output: PlacementSchema,
  permissions: ['merchandising:write'],
});

export const placementUpdate = registry.define({
  name: 'placement.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update a recommendation placement',
  summary:
    'Changes the fields of a placement (status active or paused pauses it on the storefront). The variants and assignment of a running experiment cannot change (STATE_TRANSITION: stop it first); editing a stopped experiment starts a new draft.',
  input: PlacementBodySchema.omit({ key: true }).partial().extend({ id: Ref }),
  output: PlacementSchema,
  permissions: ['merchandising:write'],
});

export const placementDelete = registry.define({
  name: 'placement.delete',
  surface: 'admin',
  kind: 'delete',
  title: 'Delete a recommendation placement',
  summary:
    'Deletes a placement and its translations. Storefront calls with its key then answer PLACEMENT_NOT_FOUND, or the built-in default for a built-in key; email templates that name it render nothing.',
  input: z.object({ id: Ref }),
  output: z.object({ deleted: z.literal(true) }),
  permissions: ['merchandising:delete'],
  destructive: true,
});

export const placementExperimentStart = registry.define({
  name: 'placement.experiment_start',
  surface: 'admin',
  kind: 'action',
  title: 'Start a placement experiment',
  summary:
    'Starts the draft A/B experiment of a placement: from now on each shopper is assigned one variant, the same one every time (§5.10.3). STATE_TRANSITION unless the experiment is a draft.',
  input: z.object({ id: Ref }),
  output: PlacementSchema,
  permissions: ['merchandising:write'],
});

export const placementExperimentStop = registry.define({
  name: 'placement.experiment_stop',
  surface: 'admin',
  kind: 'action',
  title: 'Stop a placement experiment',
  summary:
    'Stops a running experiment; every shopper gets the placement itself again. `winner` records the best variant (promote it with placement.experiment_promote_winner).',
  input: z.object({ id: Ref, winner: z.string().regex(AB_VARIANT_KEY).optional() }),
  output: PlacementSchema,
  permissions: ['merchandising:write'],
});

export const placementExperimentPromoteWinner = registry.define({
  name: 'placement.experiment_promote_winner',
  surface: 'admin',
  kind: 'action',
  title: 'Promote the winner of a placement experiment',
  summary:
    "Copies the winning variant's strategy and max_items into the placement and removes the experiment (§7.4). `winner` defaults to the one recorded on stop; a running experiment stops.",
  input: z.object({ id: Ref, winner: z.string().regex(AB_VARIANT_KEY).optional() }),
  output: PlacementSchema,
  permissions: ['merchandising:write'],
});

const PlacementEventData = z.object({
  placement_id: z.string(),
  key: z.string(),
  surface: z.enum(PLACEMENT_SURFACE_VALUES),
  status: z.enum(PLACEMENT_STATUS_VALUES),
  experiment_status: z.enum(PLACEMENT_EXPERIMENT_STATUS_VALUES).nullable(),
});
const SAMPLE_PLACEMENT_EVENT = {
  placement_id: 'rcp_0000000000000000000000',
  key: 'pdp_complete_the_look',
  surface: 'pdp' as const,
  status: 'active' as const,
  experiment_status: null,
};

export const merchandisingPlacementCreated = eventRegistry.define({
  type: 'merchandising.placement.created',
  emitterModule: 'F11',
  subjectType: 'recommendation_placement',
  description: 'A recommendation placement was created.',
  data: PlacementEventData,
  sample: SAMPLE_PLACEMENT_EVENT,
  requiredPermission: 'merchandising:read',
});
export const merchandisingPlacementUpdated = eventRegistry.define({
  type: 'merchandising.placement.updated',
  emitterModule: 'F11',
  subjectType: 'recommendation_placement',
  description:
    'A recommendation placement changed: its fields, status, translations or experiment state (start, stop, promoted winner).',
  data: PlacementEventData.extend({ changed_fields: z.array(z.string()) }),
  sample: { ...SAMPLE_PLACEMENT_EVENT, changed_fields: ['strategy'] },
  requiredPermission: 'merchandising:read',
});
export const merchandisingPlacementDeleted = eventRegistry.define({
  type: 'merchandising.placement.deleted',
  emitterModule: 'F11',
  subjectType: 'recommendation_placement',
  description: 'A recommendation placement was deleted (campaign items linking it unlink, C-25).',
  data: PlacementEventData,
  sample: SAMPLE_PLACEMENT_EVENT,
  requiredPermission: 'merchandising:read',
});
