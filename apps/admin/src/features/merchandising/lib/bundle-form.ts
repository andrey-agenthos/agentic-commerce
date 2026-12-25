import type { Bundle, BundleChoiceGroup, BundleComponent, Variant } from '@commerce/contracts';

/** A decimal amount as the API takes it; a comma is read as the decimal point. */
export function amountOf(text: string): string {
  return text.trim().replace(',', '.');
}

export const isAmount = (text: string) => /^\d+(\.\d{1,4})?$/.test(amountOf(text));
export const isSignedAmount = (text: string) => /^-?\d+(\.\d{1,4})?$/.test(amountOf(text));

/** The filled amounts of a per-channel field; empty ones are left out. */
export function filledAmounts(values: Readonly<Record<string, string>>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(values)
      .filter(([, value]) => value.trim() !== '')
      .map(([channel, value]) => [channel, amountOf(value)]),
  );
}

export type ComponentDraft = {
  /** The variant or choice group id: one row each. */
  key: string;
  kind: 'variant' | 'group';
  quantity: string;
  optional: boolean;
  selected: boolean;
  deltas: Record<string, string>;
  weight: string;
};

export function draftOf(component: BundleComponent): ComponentDraft {
  return {
    key: component.component_variant_id ?? component.choice_group_id ?? component.id,
    kind: component.component_variant_id === null ? 'group' : 'variant',
    quantity: String(component.quantity),
    optional: component.is_optional,
    selected: component.default_selected,
    deltas: { ...component.optional_price_deltas },
    weight: component.allocation_weight ?? '',
  };
}

export function newDraft(kind: ComponentDraft['kind'], key: string): ComponentDraft {
  return { key, kind, quantity: '1', optional: false, selected: true, deltas: {}, weight: '' };
}

export type ComponentIssue = 'quantity' | 'weight' | 'delta';

export function componentIssue(
  rows: readonly ComponentDraft[],
  manualWeights: boolean,
): ComponentIssue | null {
  const quantityOk = (text: string) =>
    /^\d+$/.test(text.trim()) && Number(text) >= 1 && Number(text) <= 100;
  if (rows.some((row) => !quantityOk(row.quantity))) return 'quantity';
  if (rows.some((row) => (manualWeights || row.weight.trim() !== '') && !isAmount(row.weight))) {
    return 'weight';
  }
  const deltas = rows.flatMap((row) => (row.optional ? Object.values(row.deltas) : []));
  if (deltas.some((value) => value.trim() !== '' && !isSignedAmount(value))) return 'delta';
  return null;
}

export function componentInput(row: ComponentDraft) {
  return {
    ...(row.kind === 'variant' ? { component_variant_id: row.key } : { choice_group_id: row.key }),
    quantity: Number(row.quantity),
    is_optional: row.optional,
    default_selected: row.selected,
    optional_price_deltas: row.optional ? filledAmounts(row.deltas) : {},
    allocation_weight: row.weight.trim() === '' ? null : amountOf(row.weight),
  };
}

/** Every variant a bundle names, for one lookup of names, prices and costs. */
export function itemIds(bundle: Bundle): string[] {
  return [
    ...bundle.variants.flatMap((variant) => [
      ...variant.components.flatMap((item) => item.component_variant_id ?? []),
      ...variant.prices.flatMap((price) => price.allocation.map((part) => part.variant_id)),
    ]),
    ...bundle.choice_groups.flatMap((group) => group.option_variant_ids),
  ];
}

export function groupInUse(bundle: Bundle, group: BundleChoiceGroup): boolean {
  return bundle.variants.some((variant) =>
    variant.components.some((item) => item.choice_group_id === group.id),
  );
}

type Price = Bundle['variants'][number]['prices'][number];

/** Margin of the default selection in percent with one decimal; null while a cost is unknown. */
export function bundleMargin(price: Price, items: ReadonlyMap<string, Variant>): number | null {
  const unit = Number(price.unit_price ?? 0);
  if (unit <= 0 || price.allocation.length === 0) return null;
  let cost = 0;
  for (const part of price.allocation) {
    const listing = items
      .get(part.variant_id)
      ?.channel_listings.find((entry) => entry.channel === price.channel_id);
    if (listing?.cost === null || listing?.cost === undefined) return null;
    cost += Number(listing.cost) * part.quantity;
  }
  return Math.round(((unit - cost) / unit) * 1000) / 10;
}

/** The items of the default selection that are not sold in the channel. */
export function notSold(price: Price, items: ReadonlyMap<string, Variant>): Variant[] {
  return price.allocation.flatMap((part) => {
    const item = items.get(part.variant_id);
    const listing = item?.channel_listings.find((entry) => entry.channel === price.channel_id);
    return item && listing?.purchasable !== true ? [item] : [];
  });
}
