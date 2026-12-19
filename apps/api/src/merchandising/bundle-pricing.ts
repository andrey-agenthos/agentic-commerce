// F11 §8.10.1–8.10.4: bundle resolution, price strategies and allocation as pure functions over
// minor units (two decimals). The handlers load the rows and F07 prices; nothing here reads a table.

export type PriceStrategy =
  'fixed_price' | 'sum_of_components' | 'sum_minus_percent' | 'sum_minus_amount';
export type PriceRounding = 'none' | 'to_99' | 'to_95' | 'to_whole';
export type AllocationMethod = 'list_price' | 'cost' | 'manual_weight';

/** "1299", "-49.5", "1580.40" → minor units. */
export function toCents(amount: string): number {
  const [whole = '0', fraction = ''] = amount.replace('-', '').split('.');
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, '0').slice(0, 2));
  return amount.startsWith('-') ? -cents : cents;
}

export function fromCents(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const value = Math.abs(cents);
  return `${sign}${Math.floor(value / 100)}.${String(value % 100).padStart(2, '0')}`;
}

/** §8.10.2 psychological rounding; never above the computed price. */
export function roundPrice(cents: number, rounding: PriceRounding): number {
  if (rounding === 'none' || cents < 100) return cents;
  const whole = Math.floor(cents / 100) * 100;
  if (rounding === 'to_whole') return whole;
  const ending = rounding === 'to_99' ? 99 : 95;
  return whole + ending > cents ? whole - (100 - ending) : whole + ending;
}

export type PriceDefinition = {
  price_strategy: PriceStrategy;
  discount_percent: string | null;
  discount_amounts: Record<string, string>;
  price_rounding: PriceRounding;
};

/**
 * The unit price of one bundle (§8.10.2). `sum` is Σ component price × quantity per bundle,
 * `fixed` the bundle variant's own listing price, `adjustments` the surcharges of chosen options
 * plus the deltas of deselected optional components (fixed price only). Null when a needed
 * price is missing.
 */
export function bundleUnitPrice(
  definition: PriceDefinition,
  channel: string,
  sum: number | null,
  fixed: number | null,
  adjustments: number,
): number | null {
  switch (definition.price_strategy) {
    case 'fixed_price':
      return fixed === null ? null : Math.max(0, fixed + adjustments);
    case 'sum_of_components':
      return sum;
    case 'sum_minus_percent': {
      if (sum === null || definition.discount_percent === null) return null;
      const factor = 1 - Number(definition.discount_percent) / 100;
      return roundPrice(Math.round(sum * factor), definition.price_rounding);
    }
    case 'sum_minus_amount': {
      const amount = definition.discount_amounts[channel];
      if (sum === null || amount === undefined) return null;
      return roundPrice(Math.max(0, sum - toCents(amount)), definition.price_rounding);
    }
  }
}

/**
 * §8.10.4: `total` split by `weights` with half-up rounding; the remainder goes to the largest
 * weight (01 §6.1) so the parts always add up to the total.
 */
export function allocate(total: number, weights: readonly number[]): number[] {
  const sum = weights.reduce((acc, weight) => acc + weight, 0);
  if (weights.length === 0) return [];
  if (sum <= 0) return weights.map((_, index) => (index === 0 ? total : 0));
  const parts = weights.map((weight) => Math.floor((total * weight) / sum + 0.5));
  const remainder = total - parts.reduce((acc, part) => acc + part, 0);
  const largest = weights.indexOf(Math.max(...weights));
  parts[largest] = (parts[largest] ?? 0) + remainder;
  return parts;
}

// ---------------------------------------------------------------------------------------------
// Resolution (§8.10.1)

export type ComponentRow = {
  id: string;
  component_variant_id: string | null;
  choice_group_id: string | null;
  quantity: number;
  is_optional: boolean;
  default_selected: boolean;
  optional_price_deltas: Record<string, string>;
  allocation_weight: string | null;
  sort_order: number;
};

export type GroupRules = {
  id: string;
  min_choices: number;
  max_choices: number;
  allow_duplicates: boolean;
  options: ReadonlySet<string>;
  option_surcharges: Record<string, Record<string, string>>;
};

export type Selection =
  | { choice_group_id: string; variant_ids: string[] }
  | { optional_component_id: string; selected: boolean };

export type ResolvedChild = {
  variant_id: string;
  /** Units per one bundle. */
  quantity: number;
  component_id: string;
  choice_group_id: string | null;
  manual_weight: string | null;
};

export class BundleResolveError extends Error {
  constructor(
    readonly code: 'BUNDLE_CHOICES_REQUIRED' | 'BUNDLE_CHOICES_INVALID',
    readonly details: Record<string, unknown>,
  ) {
    super(code);
  }
}

/**
 * The children of one bundle unit for these selections, and the price adjustments of a
 * fixed-price bundle in `channel` (option surcharges and deselected optional components).
 */
export function resolveChildren(
  components: readonly ComponentRow[],
  groups: ReadonlyMap<string, GroupRules>,
  selections: readonly Selection[],
  channel: string,
): { children: ResolvedChild[]; adjustments: number } {
  const chosen = new Map<string, string[]>();
  const toggles = new Map<string, boolean>();
  for (const selection of selections) {
    if ('choice_group_id' in selection)
      chosen.set(selection.choice_group_id, selection.variant_ids);
    else toggles.set(selection.optional_component_id, selection.selected);
  }
  const children: ResolvedChild[] = [];
  let adjustments = 0;
  const ordered = [...components].sort((a, b) => a.sort_order - b.sort_order);
  for (const component of ordered) {
    if (component.is_optional && !(toggles.get(component.id) ?? component.default_selected)) {
      const delta = component.optional_price_deltas[channel];
      if (delta !== undefined) adjustments += toCents(delta);
      continue;
    }
    const base = {
      component_id: component.id,
      manual_weight: component.allocation_weight,
    };
    if (component.component_variant_id !== null) {
      children.push({
        ...base,
        variant_id: component.component_variant_id,
        quantity: component.quantity,
        choice_group_id: null,
      });
      continue;
    }
    const groupId = component.choice_group_id ?? '';
    const group = groups.get(groupId);
    const picks = chosen.get(groupId);
    if (!group)
      throw new BundleResolveError('BUNDLE_CHOICES_INVALID', { choice_group_id: groupId });
    if (picks === undefined || picks.length === 0) {
      throw new BundleResolveError('BUNDLE_CHOICES_REQUIRED', { choice_group_id: groupId });
    }
    const counts = new Map<string, number>();
    for (const pick of picks) counts.set(pick, (counts.get(pick) ?? 0) + 1);
    const invalid =
      picks.length < group.min_choices ||
      picks.length > group.max_choices ||
      (!group.allow_duplicates && counts.size !== picks.length) ||
      picks.some((pick) => !group.options.has(pick));
    if (invalid) {
      throw new BundleResolveError('BUNDLE_CHOICES_INVALID', {
        choice_group_id: groupId,
        min_choices: group.min_choices,
        max_choices: group.max_choices,
      });
    }
    for (const [variant, count] of counts) {
      children.push({
        ...base,
        variant_id: variant,
        quantity: component.quantity * count,
        choice_group_id: groupId,
      });
      const surcharge = group.option_surcharges[variant]?.[channel];
      if (surcharge !== undefined) adjustments += toCents(surcharge) * count;
    }
  }
  return { children, adjustments };
}

/** The default selection of a bundle: the first `min_choices` options of every group. */
export function defaultSelections(
  components: readonly ComponentRow[],
  groups: ReadonlyMap<string, GroupRules>,
): Selection[] {
  const selections: Selection[] = [];
  for (const component of components) {
    const group = component.choice_group_id ? groups.get(component.choice_group_id) : undefined;
    if (!group) continue;
    const options = [...group.options];
    const picks = group.allow_duplicates
      ? Array.from({ length: group.min_choices }, () => options[0] ?? '')
      : options.slice(0, group.min_choices);
    selections.push({ choice_group_id: group.id, variant_ids: picks.filter(Boolean) });
  }
  return selections;
}

/** §8.10.4 weights of the children, given each child's unit list price and cost (minor units). */
export function allocationWeights(
  method: AllocationMethod,
  children: readonly ResolvedChild[],
  prices: ReadonlyMap<string, number>,
  costs: ReadonlyMap<string, number>,
): number[] {
  const byList = children.map((child) => (prices.get(child.variant_id) ?? 0) * child.quantity);
  if (method === 'manual_weight') {
    return children.map((child) => Number(child.manual_weight ?? '1') * child.quantity);
  }
  if (method === 'cost' && children.every((child) => costs.has(child.variant_id))) {
    return children.map((child) => (costs.get(child.variant_id) ?? 0) * child.quantity);
  }
  return byList;
}
