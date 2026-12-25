import {
  AB_VARIANT_KEY,
  DEFAULT_PLACEMENTS,
  SURFACE_CONTEXT_TYPES,
  type Placement,
  type PlacementBody,
  type PlacementDefaults,
  type PlacementExperiment,
  type RecommendationSource,
  type RelationTypeValue,
} from '@commerce/contracts';
import type { MessageDescriptor } from '../../../shared/i18n';
import { placementMessages } from './placement-messages';

// The placement editor's form model (F11 §12.6): text inputs hold strings, the body is built and
// checked here so the page, the preview and the tests share one conversion.

const issue = placementMessages.editor.issue;
const e = placementMessages.editor;
const FIELD = {
  overfetch: e.strategy.overfetch,
  weight: e.strategy.weight,
  max: e.strategy.max,
  min_items: e.minItems,
  max_items: e.maxItems,
  cache_ttl_seconds: e.cacheTtl,
  max_per_category: e.diversity.perCategory,
  max_per_brand: e.diversity.perBrand,
  min_ratio: e.filters.minRatio,
  max_ratio: e.filters.maxRatio,
  min_rating: e.filters.minRating,
  exclude_purchased_days: e.filters.excludePurchased,
  margin_floor: e.filters.marginFloor,
} as const;
const numberIssue = (field: keyof typeof FIELD): DraftIssue => ({
  message: issue.number,
  field: FIELD[field],
});

type Surface = Placement['surface'];
type ContextType = Placement['context_type'];
type Kind = NonNullable<Placement['filters']['product_kinds']>[number];

/** Sources with data in the read path today (F11.7); the others are kept but skipped. */
export const AVAILABLE_SOURCES: readonly RecommendationSource[] = [
  'manual',
  'rules',
  'copurchase',
  'coview',
  'ai_complements',
  'ai_similarity',
  'relations_any',
  'bestsellers_in_category',
  'bestsellers_in_complementary_categories',
  'buy_again',
  'promotion_offers',
  'threshold_fillers',
];

export type StepDraft = {
  source: RecommendationSource;
  weight: string;
  max: string;
  fallback_only: boolean;
  /** Empty = every type of the placement. */
  relation_types: RelationTypeValue[];
  /** Kept as stored (no editor yet). */
  params?: Record<string, unknown> | undefined;
};

export type StrategyDraft = {
  mode: 'weighted_blend' | 'chain_fill';
  overfetch: string;
  steps: StepDraft[];
  /** Boosts and personalization are kept as stored (their editors come later). */
  boosts: Placement['strategy']['boosts'];
  personalize?: Record<string, unknown> | undefined;
};

export type VariantDraft = {
  key: string;
  label: string;
  weight: string;
  max_items: string;
  /** Off: the variant runs the placement strategy. */
  override: boolean;
  strategy: StrategyDraft;
};

export type ExperimentDraft = {
  assignment: PlacementExperiment['assignment'];
  primary_metric: PlacementExperiment['primary_metric'];
  variants: VariantDraft[];
};

export type TranslationDraft = { locale: string; title: string; subtitle: string };

export type PlacementDraft = {
  key: string;
  name: string;
  title: string;
  subtitle: string;
  surface: Surface;
  context_type: ContextType;
  active: boolean;
  relation_types: RelationTypeValue[];
  channel_ids: string[];
  min_items: string;
  max_items: string;
  cache_ttl_seconds: string;
  include_reason_labels: boolean;
  include_bundle_offers: boolean;
  strategy: StrategyDraft;
  filters: {
    in_stock: Placement['filters']['in_stock'];
    exclude_in_cart: boolean;
    exclude_anchor_product: boolean;
    exclude_gift_cards: boolean;
    min_ratio: string;
    max_ratio: string;
    min_rating: string;
    /** Empty = products already bought may show. */
    exclude_purchased_days: string;
    margin_floor: string;
    require_cost: boolean;
    /** Empty = every kind. */
    product_kinds: Kind[];
    exclude_selector: unknown;
    include_selector: unknown;
    /** The fields without an editor, kept as stored. */
    rest: Partial<Placement['filters']>;
  };
  max_per_category: string;
  max_per_brand: string;
  translations: TranslationDraft[];
  experiment: ExperimentDraft | null;
};

const text = (value: number | null | undefined) =>
  value === null || value === undefined ? '' : String(value);

const builtIn = (key: string) =>
  (DEFAULT_PLACEMENTS as Record<string, PlacementDefaults | undefined>)[key];

function strategyDraft(strategy: Placement['strategy']): StrategyDraft {
  return {
    mode: strategy.mode,
    overfetch: String(strategy.overfetch),
    steps: strategy.steps.map((step) => ({
      source: step.source,
      weight: text(step.weight),
      max: text(step.max),
      fallback_only: step.fallback_only === true,
      relation_types: [...(step.relation_types ?? [])],
      ...(step.params === undefined ? {} : { params: step.params }),
    })),
    boosts: strategy.boosts,
    ...(strategy.personalize === undefined ? {} : { personalize: strategy.personalize }),
  };
}

export function emptyStrategy(): StrategyDraft {
  return {
    mode: 'weighted_blend',
    overfetch: '3',
    steps: [
      { source: 'manual', weight: '', max: '', fallback_only: false, relation_types: [] },
      { source: 'rules', weight: '', max: '', fallback_only: false, relation_types: [] },
    ],
    boosts: [],
  };
}

export function emptyVariant(key: string, weight: number): VariantDraft {
  return {
    key,
    label: '',
    weight: String(weight),
    max_items: '',
    override: false,
    strategy: emptyStrategy(),
  };
}

export function emptyExperiment(): ExperimentDraft {
  return {
    assignment: 'visitor',
    primary_metric: 'attach_rate',
    variants: [emptyVariant('A', 50), emptyVariant('B', 50)],
  };
}

/** A new placement; with a built-in key, its §8.11.1 default. */
export function emptyPlacementDraft(fromKey?: string): PlacementDraft {
  const defaults = fromKey === undefined ? undefined : builtIn(fromKey);
  const surface: Surface = defaults?.surface ?? 'pdp';
  return {
    key: fromKey ?? '',
    name: '',
    title: '',
    subtitle: '',
    surface,
    context_type: defaults?.context_type ?? SURFACE_CONTEXT_TYPES[surface][0] ?? 'product',
    active: true,
    relation_types: [...(defaults?.relation_types ?? ['complementary', 'accessory'])],
    channel_ids: [],
    min_items: String(defaults?.min_items ?? 1),
    max_items: String(defaults?.max_items ?? 8),
    cache_ttl_seconds: '300',
    include_reason_labels: true,
    include_bundle_offers: true,
    strategy:
      defaults === undefined
        ? emptyStrategy()
        : {
            mode: 'weighted_blend',
            overfetch: '3',
            steps: defaults.steps.map((step) => ({
              source: step.source,
              weight: String(step.weight),
              max: '',
              fallback_only: step.fallback_only === true,
              relation_types: [],
            })),
            boosts: [],
          },
    filters: {
      in_stock: 'any_variant',
      exclude_in_cart: true,
      exclude_anchor_product: true,
      exclude_gift_cards: true,
      min_ratio: '',
      max_ratio: '',
      min_rating: '',
      exclude_purchased_days: '',
      margin_floor: '',
      require_cost: false,
      product_kinds: [],
      exclude_selector: null,
      include_selector: null,
      rest: {},
    },
    max_per_category: '2',
    max_per_brand: '3',
    translations: [],
    experiment: null,
  };
}

export function draftFromPlacement(placement: Placement): PlacementDraft {
  const { filters } = placement;
  const {
    in_stock,
    exclude_in_cart,
    exclude_anchor_product,
    exclude_gift_cards,
    price_band,
    min_rating,
    product_kinds,
    exclude_selector,
    include_selector,
    exclude_purchased_within_days,
    margin_floor_percent,
    require_cost,
    ...rest
  } = filters;
  const experiment = placement.experiment;
  return {
    key: placement.key,
    name: placement.name,
    title: placement.title ?? '',
    subtitle: placement.subtitle ?? '',
    surface: placement.surface,
    context_type: placement.context_type,
    active: placement.status === 'active',
    relation_types: [...placement.relation_types],
    channel_ids: [...placement.channel_ids],
    min_items: String(placement.min_items),
    max_items: String(placement.max_items),
    cache_ttl_seconds: String(placement.cache_ttl_seconds),
    include_reason_labels: placement.include_reason_labels,
    include_bundle_offers: placement.include_bundle_offers,
    strategy: strategyDraft(placement.strategy),
    filters: {
      in_stock,
      exclude_in_cart,
      exclude_anchor_product,
      exclude_gift_cards,
      min_ratio: text(price_band?.min_ratio),
      max_ratio: text(price_band?.max_ratio),
      min_rating: text(min_rating),
      exclude_purchased_days: text(exclude_purchased_within_days),
      margin_floor: text(margin_floor_percent),
      require_cost,
      product_kinds: [...(product_kinds ?? [])],
      exclude_selector,
      include_selector,
      rest,
    },
    max_per_category: text(placement.diversity.max_per_category),
    max_per_brand: text(placement.diversity.max_per_brand),
    translations: placement.translations.map((translation) => ({
      locale: translation.locale,
      title: translation.title ?? '',
      subtitle: translation.subtitle ?? '',
    })),
    experiment:
      experiment === null
        ? null
        : {
            assignment: experiment.assignment,
            primary_metric: experiment.primary_metric,
            variants: experiment.variants.map((variant) => ({
              key: variant.key,
              label: variant.label ?? '',
              weight: String(variant.weight),
              max_items: text(variant.max_items),
              override: variant.strategy !== null,
              strategy:
                variant.strategy === null
                  ? strategyDraft(placement.strategy)
                  : strategyDraft(variant.strategy),
            })),
          },
  };
}

/** A copy of a placement under a new key (the list's Duplicate). */
export function duplicateDraft(placement: Placement): PlacementDraft {
  const draft = draftFromPlacement(placement);
  return { ...draft, key: `${placement.key}_copy`.slice(0, 64), experiment: null };
}

const num = (value: string) => (value.trim() === '' ? null : Number(value.replace(',', '.')));

/** `field` names the input of a number issue (rendered into `{field}`). */
export type DraftIssue = {
  message: MessageDescriptor;
  params?: Record<string, string | number>;
  field?: MessageDescriptor;
};

function strategyIssues(strategy: StrategyDraft, out: DraftIssue[]) {
  const overfetch = num(strategy.overfetch);
  if (overfetch === null || !Number.isInteger(overfetch) || overfetch < 1 || overfetch > 10) {
    out.push(numberIssue('overfetch'));
  }
  for (const step of strategy.steps) {
    const weight = num(step.weight);
    if (weight !== null && (Number.isNaN(weight) || weight < 0 || weight > 1)) {
      out.push(numberIssue('weight'));
    }
    const max = num(step.max);
    if (max !== null && (!Number.isInteger(max) || max < 1 || max > 50)) {
      out.push(numberIssue('max'));
    }
  }
}

/** What blocks saving, in the order of the form. */
export function draftIssues(draft: PlacementDraft): DraftIssue[] {
  const out: DraftIssue[] = [];
  if (!/^[a-z0-9_]{2,64}$/.test(draft.key)) out.push({ message: issue.key });
  if (draft.name.trim() === '') out.push({ message: issue.name });
  if (draft.relation_types.length === 0) out.push({ message: issue.relationTypes });
  const min = num(draft.min_items);
  const max = num(draft.max_items);
  if (min === null || !Number.isInteger(min) || min < 0 || min > 50) {
    out.push(numberIssue('min_items'));
  }
  if (max === null || !Number.isInteger(max) || max < 1 || max > 50) {
    out.push(numberIssue('max_items'));
  }
  if (min !== null && max !== null && min > max) out.push({ message: issue.minMax });
  const ttl = num(draft.cache_ttl_seconds);
  if (ttl === null || !Number.isInteger(ttl) || ttl < 0 || ttl > 86_400) {
    out.push(numberIssue('cache_ttl_seconds'));
  }
  for (const field of ['max_per_category', 'max_per_brand'] as const) {
    const value = num(draft[field]);
    if (value !== null && (!Number.isInteger(value) || value < 1 || value > 50)) {
      out.push(numberIssue(field));
    }
  }
  for (const field of ['min_ratio', 'max_ratio', 'min_rating'] as const) {
    const value = num(draft.filters[field]);
    if (value !== null && (Number.isNaN(value) || value < 0)) {
      out.push(numberIssue(field));
    }
  }
  const days = num(draft.filters.exclude_purchased_days);
  if (days !== null && (!Number.isInteger(days) || days < 0)) {
    out.push(numberIssue('exclude_purchased_days'));
  }
  const margin = num(draft.filters.margin_floor);
  if (margin !== null && (Number.isNaN(margin) || margin < 0 || margin > 100)) {
    out.push(numberIssue('margin_floor'));
  }
  strategyIssues(draft.strategy, out);
  const locales = draft.translations.map((translation) => translation.locale);
  if (new Set(locales).size !== locales.length) out.push({ message: issue.translationLocale });
  if (draft.experiment !== null) {
    const keys = draft.experiment.variants.map((variant) => variant.key);
    if (keys.some((key) => !AB_VARIANT_KEY.test(key)) || new Set(keys).size !== keys.length) {
      out.push({ message: issue.variantKey });
    }
    const sum = experimentSum(draft.experiment);
    if (sum !== 100) out.push({ message: issue.weights, params: { sum } });
    for (const variant of draft.experiment.variants) {
      const items = num(variant.max_items);
      if (items !== null && (!Number.isInteger(items) || items < 1 || items > 50)) {
        out.push(numberIssue('max_items'));
      }
      if (variant.override) strategyIssues(variant.strategy, out);
    }
  }
  return out;
}

export const experimentSum = (experiment: ExperimentDraft) =>
  experiment.variants.reduce((sum, variant) => sum + (num(variant.weight) ?? 0), 0);

export function strategyToBody(strategy: StrategyDraft): NonNullable<PlacementBody['strategy']> {
  return {
    mode: strategy.mode,
    overfetch: num(strategy.overfetch) ?? 3,
    steps: strategy.steps.map((step) => {
      const weight = num(step.weight);
      const max = num(step.max);
      return {
        source: step.source,
        ...(weight === null ? {} : { weight }),
        ...(max === null ? {} : { max }),
        ...(step.fallback_only ? { fallback_only: true } : {}),
        ...(step.relation_types.length === 0 ? {} : { relation_types: step.relation_types }),
        ...(step.params === undefined ? {} : { params: step.params }),
      };
    }),
    boosts: strategy.boosts,
    ...(strategy.personalize === undefined ? {} : { personalize: strategy.personalize }),
  };
}

export function filtersToBody(draft: PlacementDraft): NonNullable<PlacementBody['filters']> {
  const { filters } = draft;
  const minRatio = num(filters.min_ratio);
  const maxRatio = num(filters.max_ratio);
  return {
    ...filters.rest,
    in_stock: filters.in_stock,
    exclude_in_cart: filters.exclude_in_cart,
    exclude_anchor_product: filters.exclude_anchor_product,
    exclude_gift_cards: filters.exclude_gift_cards,
    price_band:
      minRatio === null && maxRatio === null ? null : { min_ratio: minRatio, max_ratio: maxRatio },
    min_rating: num(filters.min_rating),
    exclude_purchased_within_days: num(filters.exclude_purchased_days),
    margin_floor_percent: num(filters.margin_floor),
    require_cost: filters.require_cost,
    product_kinds: filters.product_kinds.length === 0 ? null : filters.product_kinds,
    exclude_selector: (filters.exclude_selector ?? null) as Record<string, unknown> | null,
    include_selector: (filters.include_selector ?? null) as Record<string, unknown> | null,
  };
}

export function diversityToBody(draft: PlacementDraft) {
  return {
    max_per_category: num(draft.max_per_category),
    max_per_brand: num(draft.max_per_brand),
  };
}

/** The `placement.create` body (update omits the key). */
export function draftToBody(draft: PlacementDraft): PlacementBody {
  return {
    key: draft.key,
    name: draft.name.trim(),
    title: draft.title.trim() === '' ? null : draft.title.trim(),
    subtitle: draft.subtitle.trim() === '' ? null : draft.subtitle.trim(),
    surface: draft.surface,
    context_type: draft.context_type,
    status: draft.active ? 'active' : 'paused',
    relation_types: draft.relation_types,
    strategy: strategyToBody(draft.strategy),
    filters: filtersToBody(draft),
    diversity: diversityToBody(draft),
    min_items: num(draft.min_items) ?? 1,
    max_items: num(draft.max_items) ?? 8,
    include_bundle_offers: draft.include_bundle_offers,
    include_reason_labels: draft.include_reason_labels,
    channel_ids: draft.channel_ids,
    cache_ttl_seconds: num(draft.cache_ttl_seconds) ?? 300,
    translations: draft.translations.map((translation) => ({
      locale: translation.locale,
      title: translation.title.trim() === '' ? null : translation.title.trim(),
      subtitle: translation.subtitle.trim() === '' ? null : translation.subtitle.trim(),
    })),
    experiment:
      draft.experiment === null
        ? null
        : {
            assignment: draft.experiment.assignment,
            primary_metric: draft.experiment.primary_metric,
            variants: draft.experiment.variants.map((variant) => ({
              key: variant.key,
              label: variant.label.trim() === '' ? null : variant.label.trim(),
              weight: num(variant.weight) ?? 0,
              strategy: variant.override ? strategyToBody(variant.strategy) : null,
              max_items: num(variant.max_items),
            })),
          },
  };
}

/** The `placement.update` fields: the body without the key, which cannot change. */
export function draftToChanges(draft: PlacementDraft): Omit<PlacementBody, 'key'> {
  return Object.fromEntries(
    Object.entries(draftToBody(draft)).filter(([name]) => name !== 'key'),
  ) as Omit<PlacementBody, 'key'>;
}

/**
 * The `placement.preview` overrides for the draft as it is; with a variant key, that variant's
 * strategy and max items over the placement's (so an unsaved variant previews too).
 */
export function draftToPreview(draft: PlacementDraft, variantKey: string | null) {
  const variant =
    variantKey === null
      ? undefined
      : draft.experiment?.variants.find((entry) => entry.key === variantKey);
  const maxItems = num(variant?.max_items ?? '') ?? num(draft.max_items) ?? 8;
  return {
    relation_types: draft.relation_types,
    strategy: strategyToBody(variant?.override === true ? variant.strategy : draft.strategy),
    filters: filtersToBody(draft),
    diversity: diversityToBody(draft),
    min_items: Math.min(num(draft.min_items) ?? 1, maxItems),
    max_items: maxItems,
  };
}
