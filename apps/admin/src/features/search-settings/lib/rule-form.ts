import type {
  MerchActions,
  MerchSelector,
  MerchandisingRule,
  SearchPreviewDraftRule,
} from '@commerce/contracts';

export type Tristate = '' | 'yes' | 'no';

/** A product selector (S-11) as the form edits it. */
export type SelectorValues = {
  product_ids: string[];
  brand_ids: string[];
  category_ids: string[];
  collection_ids: string[];
  tag_ids: string[];
  attribute_id: string;
  value_ids: string[];
  price_min: string;
  price_max: string;
  on_sale: Tristate;
  in_stock: Tristate;
  published_within_days: number | null;
};

export type RuleValues = {
  name: string;
  description: string;
  trigger_type: MerchandisingRule['trigger_type'];
  queries: string[];
  query_match: NonNullable<MerchandisingRule['query_match']>;
  category_id: string;
  include_subcategories: boolean;
  collection_id: string;
  brand_id: string;
  channel_ids: string[];
  locales: string[];
  segment_ids: string[];
  starts_at: string;
  ends_at: string;
  pins: { product_id: string; position: number | null }[];
  boosts: { selector: SelectorValues; factor: number | null }[];
  buries: { selector: SelectorValues; factor: number | null }[];
  hides: { selector: SelectorValues }[];
  filters: { facet_key: string; values: string[] }[];
  sort: string;
  banner_on: boolean;
  banner_key: string;
  banner_position: 'top' | 'inline' | 'bottom';
  banner_data: string;
  stop_processing: boolean;
  priority: number | null;
};

export const EMPTY_SELECTOR: SelectorValues = {
  product_ids: [],
  brand_ids: [],
  category_ids: [],
  collection_ids: [],
  tag_ids: [],
  attribute_id: '',
  value_ids: [],
  price_min: '',
  price_max: '',
  on_sale: '',
  in_stock: '',
  published_within_days: null,
};

const tristate = (value: boolean | undefined): Tristate =>
  value === undefined ? '' : value ? 'yes' : 'no';

function selectorValues(selector: MerchSelector): SelectorValues {
  return {
    product_ids: selector.product_ids ?? [],
    brand_ids: selector.brand_ids ?? [],
    category_ids: selector.category_ids ?? [],
    collection_ids: selector.collection_ids ?? [],
    tag_ids: selector.tag_ids ?? [],
    attribute_id: selector.attribute?.attribute_id ?? '',
    value_ids: selector.attribute?.value_ids ?? [],
    price_min: selector.price?.min ?? '',
    price_max: selector.price?.max ?? '',
    on_sale: tristate(selector.on_sale),
    in_stock: tristate(selector.in_stock),
    published_within_days: selector.published_within_days ?? null,
  };
}

/** The form of a saved rule, or of a new one. */
export function ruleValues(rule: MerchandisingRule | null): RuleValues {
  const actions = rule?.actions ?? {};
  return {
    name: rule?.name ?? '',
    description: rule?.description ?? '',
    trigger_type: rule?.trigger_type ?? 'query',
    queries: rule?.queries ?? [],
    query_match: rule?.query_match ?? 'exact',
    category_id: rule?.category_id ?? '',
    include_subcategories: rule?.include_subcategories ?? true,
    collection_id: rule?.collection_id ?? '',
    brand_id: rule?.brand_id ?? '',
    channel_ids: rule?.channel_ids ?? [],
    locales: rule?.locales ?? [],
    segment_ids: rule?.segment_ids ?? [],
    starts_at: rule?.starts_at ?? '',
    ends_at: rule?.ends_at ?? '',
    pins: (actions.pins ?? []).map((pin) => ({ ...pin })),
    boosts: (actions.boosts ?? []).map((boost) => ({
      selector: selectorValues(boost.selector),
      factor: boost.factor,
    })),
    buries: (actions.buries ?? []).map((bury) => ({
      selector: selectorValues(bury.selector),
      factor: bury.factor,
    })),
    hides: (actions.hides ?? []).map((hide) => ({ selector: selectorValues(hide.selector) })),
    filters: (actions.filters ?? []).map((filter) => ({ ...filter, values: [...filter.values] })),
    sort: actions.sort ?? '',
    banner_on: actions.banner !== null && actions.banner !== undefined,
    banner_key: actions.banner?.key ?? '',
    banner_position: actions.banner?.position ?? 'top',
    banner_data: actions.banner ? JSON.stringify(actions.banner.data, null, 2) : '{}',
    stop_processing: rule?.stop_processing ?? false,
    priority: rule?.priority ?? null,
  };
}

const fromTristate = (value: Tristate) => (value === '' ? undefined : value === 'yes');

/** The S-11 selector of the form; empty parts are left out. */
export function toSelector(values: SelectorValues): MerchSelector {
  const selector: MerchSelector = {};
  if (values.product_ids.length > 0) selector.product_ids = values.product_ids;
  if (values.brand_ids.length > 0) selector.brand_ids = values.brand_ids;
  if (values.category_ids.length > 0) selector.category_ids = values.category_ids;
  if (values.collection_ids.length > 0) selector.collection_ids = values.collection_ids;
  if (values.tag_ids.length > 0) selector.tag_ids = values.tag_ids;
  if (values.attribute_id !== '' && values.value_ids.length > 0) {
    selector.attribute = { attribute_id: values.attribute_id, value_ids: values.value_ids };
  }
  const min = values.price_min.trim();
  const max = values.price_max.trim();
  if (min !== '' || max !== '') {
    selector.price = { ...(min === '' ? {} : { min }), ...(max === '' ? {} : { max }) };
  }
  const onSale = fromTristate(values.on_sale);
  if (onSale !== undefined) selector.on_sale = onSale;
  const inStock = fromTristate(values.in_stock);
  if (inStock !== undefined) selector.in_stock = inStock;
  if (values.published_within_days !== null) {
    selector.published_within_days = values.published_within_days;
  }
  return selector;
}

/** The banner data is a JSON object, or the form is wrong. */
export function parseBannerData(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text === '' ? '{}' : text);
    return value !== null && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export function toActions(values: RuleValues): MerchActions {
  const actions: MerchActions = {};
  if (values.pins.length > 0) {
    actions.pins = values.pins
      .filter((pin) => pin.product_id !== '')
      .map((pin, index) => ({ product_id: pin.product_id, position: pin.position ?? index + 1 }));
  }
  if (values.boosts.length > 0) {
    actions.boosts = values.boosts.map((boost) => ({
      selector: toSelector(boost.selector),
      factor: boost.factor ?? 2,
    }));
  }
  if (values.buries.length > 0) {
    actions.buries = values.buries.map((bury) => ({
      selector: toSelector(bury.selector),
      factor: bury.factor ?? 0.5,
    }));
  }
  if (values.hides.length > 0) {
    actions.hides = values.hides.map((hide) => ({ selector: toSelector(hide.selector) }));
  }
  if (values.filters.length > 0) {
    actions.filters = values.filters.map((filter) => ({
      facet_key: filter.facet_key.trim(),
      values: filter.values,
    }));
  }
  actions.sort = values.sort === '' ? null : (values.sort as NonNullable<MerchActions['sort']>);
  const data = parseBannerData(values.banner_data);
  actions.banner =
    values.banner_on && data !== null
      ? { key: values.banner_key.trim(), position: values.banner_position, data }
      : null;
  return actions;
}

/** Whether the actions do anything (a rule needs at least one action). */
export function hasActions(actions: MerchActions): boolean {
  return (
    (actions.pins?.length ?? 0) > 0 ||
    (actions.boosts?.length ?? 0) > 0 ||
    (actions.buries?.length ?? 0) > 0 ||
    (actions.hides?.length ?? 0) > 0 ||
    (actions.filters?.length ?? 0) > 0 ||
    (actions.sort ?? null) !== null ||
    (actions.banner ?? null) !== null
  );
}

/** The create/update body of the form (`search_merchandising_rule.create` without an id). */
export function toRulePayload(values: RuleValues) {
  const trigger = values.trigger_type;
  const orNull = (value: string) => (value.trim() === '' ? null : value.trim());
  return {
    name: values.name.trim(),
    description: orNull(values.description),
    trigger_type: trigger,
    queries: trigger === 'query' ? values.queries : [],
    query_match: trigger === 'query' ? values.query_match : null,
    category_id: trigger === 'category' ? orNull(values.category_id) : null,
    include_subcategories: values.include_subcategories,
    collection_id: trigger === 'collection' ? orNull(values.collection_id) : null,
    brand_id: trigger === 'brand' ? orNull(values.brand_id) : null,
    channel_ids: values.channel_ids,
    locales: values.locales,
    segment_ids: values.segment_ids,
    starts_at: orNull(values.starts_at),
    ends_at: orNull(values.ends_at),
    actions: toActions(values),
    stop_processing: values.stop_processing,
    ...(values.priority === null ? {} : { priority: values.priority }),
  };
}

/** The rule under preview: the form as an unsaved rule (standing in for the saved one). */
export function toDraftRule(values: RuleValues, id: string | null): SearchPreviewDraftRule | null {
  const payload = toRulePayload(values);
  if (!hasActions(payload.actions)) return null;
  const { name, ...rest } = payload;
  return { ...rest, ...(name === '' ? {} : { name }), ...(id === null ? {} : { id }) };
}
