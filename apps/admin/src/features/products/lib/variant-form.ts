import { VariantInputSchema, type Variant } from '@commerce/contracts';
import { draftsOf, type AttributeDrafts } from './attribute-values';
import { entriesFromObject, entriesToObject, type MetadataEntry } from '../../../shared/form';
import {
  gramsToUnit,
  isDimensionUnit,
  isWeightUnit,
  mmToUnit,
  type DimensionUnit,
  type WeightUnit,
} from './units';

export type PriceRow = {
  channel: string;
  currency: string;
  price: string;
  compare_at: string;
  cost: string;
  is_available_for_purchase: boolean;
};

export type VariantValues = {
  name: string;
  sku: string;
  gtin: string;
  isbn: string;
  mpn: string;
  external_reference: string;
  track_inventory: boolean;
  weight_value: string;
  weight_unit: WeightUnit;
  length: string;
  width: string;
  height: string;
  dimension_unit: DimensionUnit;
  min_per_order: string;
  max_per_order: string;
  increment: string;
  max_per_customer: string;
  preorder_enabled: boolean;
  preorder_end_at: string;
  preorder_ships_on: string;
  preorder_threshold: string;
  is_shipping_required: 'inherit' | 'yes' | 'no';
  prices: PriceRow[];
  /** Sent by the hooks (`attributeEntries`), which know the assignments of the type. */
  attributes: AttributeDrafts;
  metadata: MetadataEntry[];
  private_metadata: MetadataEntry[];
};

export type Units = { weight: string; dimension: string };

const text = (value: string | number | null | undefined) =>
  value === null || value === undefined ? '' : String(value);

/** The form values of a variant; weight and dimensions in the store's units. */
export function variantToValues(variant: Variant, units: Units): VariantValues {
  const weightUnit = isWeightUnit(units.weight) ? units.weight : 'kg';
  const dimensionUnit = isDimensionUnit(units.dimension) ? units.dimension : 'cm';
  return {
    name: text(variant.name),
    sku: text(variant.sku),
    gtin: text(variant.gtin),
    isbn: text(variant.isbn),
    mpn: text(variant.mpn),
    external_reference: text(variant.external_reference),
    track_inventory: variant.track_inventory,
    weight_value: gramsToUnit(variant.weight_grams, weightUnit),
    weight_unit: weightUnit,
    length: mmToUnit(variant.dimensions_mm.length, dimensionUnit),
    width: mmToUnit(variant.dimensions_mm.width, dimensionUnit),
    height: mmToUnit(variant.dimensions_mm.height, dimensionUnit),
    dimension_unit: dimensionUnit,
    min_per_order: text(variant.quantity_limits.min_per_order),
    max_per_order: text(variant.quantity_limits.max_per_order),
    increment: text(variant.quantity_limits.increment),
    max_per_customer: text(variant.quantity_limits.max_per_customer),
    preorder_enabled: variant.preorder.enabled,
    preorder_end_at: text(variant.preorder.end_at),
    preorder_ships_on: text(variant.preorder.ships_on),
    preorder_threshold: text(variant.preorder.global_threshold),
    is_shipping_required:
      variant.is_shipping_required === null
        ? 'inherit'
        : variant.is_shipping_required
          ? 'yes'
          : 'no',
    prices: variant.channel_listings.map((listing) => ({
      channel: listing.channel,
      currency: listing.currency,
      price: text(listing.price),
      compare_at: text(listing.compare_at),
      cost: text(listing.cost),
      is_available_for_purchase: listing.is_available_for_purchase,
    })),
    attributes: draftsOf(variant.attributes),
    metadata: entriesFromObject(variant.metadata),
    private_metadata: entriesFromObject(variant.private_metadata),
  };
}

const nullable = (value: string) => (value.trim() === '' ? null : value.trim());
const whole = (value: string) => (value.trim() === '' ? null : Number(value));

/** Field groups of `VariantValues` that are sent as one object. */
const GROUPS: Record<string, readonly (keyof VariantValues)[]> = {
  weight: ['weight_value', 'weight_unit'],
  dimensions: ['length', 'width', 'height', 'dimension_unit'],
  quantity_limits: ['min_per_order', 'max_per_order', 'increment', 'max_per_customer'],
  preorder: ['preorder_enabled', 'preorder_end_at', 'preorder_ships_on', 'preorder_threshold'],
};

const touched = (group: keyof typeof GROUPS, changed: ReadonlySet<string>) =>
  GROUPS[group]?.some((key) => changed.has(key)) ?? false;

/**
 * The `variant.update` / `variant.create` body for the changed fields (all of them when `changed`
 * is null). Prices are separate: see `listingPatch`.
 */
export function variantPayload(
  values: VariantValues,
  changed: ReadonlySet<string> | null,
): Record<string, unknown> {
  const has = (key: string) => changed === null || changed.has(key);
  const group = (name: keyof typeof GROUPS) => changed === null || touched(name, changed);
  const payload: Record<string, unknown> = {};
  if (has('name')) payload['name'] = nullable(values.name);
  if (has('sku')) payload['sku'] = nullable(values.sku);
  if (has('gtin')) payload['gtin'] = nullable(values.gtin);
  if (has('isbn')) payload['isbn'] = nullable(values.isbn);
  if (has('mpn')) payload['mpn'] = nullable(values.mpn);
  if (has('external_reference'))
    payload['external_reference'] = nullable(values.external_reference);
  if (has('track_inventory')) payload['track_inventory'] = values.track_inventory;
  if (has('is_shipping_required')) {
    payload['is_shipping_required'] =
      values.is_shipping_required === 'inherit' ? null : values.is_shipping_required === 'yes';
  }
  if (group('weight')) {
    payload['weight'] =
      values.weight_value.trim() === ''
        ? null
        : { value: values.weight_value.trim(), unit: values.weight_unit };
  }
  if (group('dimensions')) {
    const dims = {
      ...(values.length.trim() ? { length: values.length.trim() } : {}),
      ...(values.width.trim() ? { width: values.width.trim() } : {}),
      ...(values.height.trim() ? { height: values.height.trim() } : {}),
    };
    payload['dimensions'] =
      Object.keys(dims).length === 0 ? null : { ...dims, unit: values.dimension_unit };
  }
  if (group('quantity_limits')) {
    payload['quantity_limits'] = {
      ...(values.min_per_order.trim() ? { min_per_order: Number(values.min_per_order) } : {}),
      max_per_order: whole(values.max_per_order),
      ...(values.increment.trim() ? { increment: Number(values.increment) } : {}),
      max_per_customer: whole(values.max_per_customer),
    };
  }
  if (group('preorder')) {
    payload['preorder'] = {
      enabled: values.preorder_enabled,
      end_at: nullable(values.preorder_end_at),
      ships_on: nullable(values.preorder_ships_on),
      global_threshold: whole(values.preorder_threshold),
    };
  }
  if (has('metadata')) payload['metadata'] = entriesToObject(values.metadata);
  if (has('private_metadata'))
    payload['private_metadata'] = entriesToObject(values.private_metadata);
  return payload;
}

const FORM_FIELD: Record<string, string> = {
  weight: 'weight_value',
  'weight.value': 'weight_value',
  dimensions: 'length',
  'dimensions.length': 'length',
  'dimensions.width': 'width',
  'dimensions.height': 'height',
  quantity_limits: 'min_per_order',
  'quantity_limits.min_per_order': 'min_per_order',
  'quantity_limits.max_per_order': 'max_per_order',
  'quantity_limits.increment': 'increment',
  'quantity_limits.max_per_customer': 'max_per_customer',
  preorder: 'preorder_end_at',
  'preorder.end_at': 'preorder_end_at',
  'preorder.ships_on': 'preorder_ships_on',
  'preorder.global_threshold': 'preorder_threshold',
};

/** Contract check of the variant fields (FE-60): form path → message. */
export function variantIssues(
  values: VariantValues,
  prefix: string,
): { name: string; message: string }[] {
  const result = VariantInputSchema.safeParse(variantPayload(values, null));
  if (result.success) return [];
  return result.error.issues.map((issue) => {
    const path = issue.path.map(String);
    const key =
      FORM_FIELD[path.slice(0, 2).join('.')] ?? FORM_FIELD[path[0] ?? ''] ?? path[0] ?? 'sku';
    return { name: `${prefix}${key}`, message: issue.message };
  });
}

type ListingItem = {
  channel: string;
  price: string | null;
  compare_at: string | null;
  cost?: string | null;
  is_available_for_purchase: boolean;
};

/** The `add_or_update` entries of `variant.update_channel_listings` for the rows that changed. */
export function listingPatch(
  next: readonly PriceRow[],
  base: readonly PriceRow[],
  canWriteCost: boolean,
): ListingItem[] {
  const before = new Map(base.map((row) => [row.channel, row]));
  return next
    .filter((row) => {
      const old = before.get(row.channel);
      return (
        !old ||
        JSON.stringify({ ...old, currency: '' }) !== JSON.stringify({ ...row, currency: '' })
      );
    })
    .map((row) => ({
      channel: row.channel,
      price: nullable(row.price),
      compare_at: nullable(row.compare_at),
      ...(canWriteCost ? { cost: nullable(row.cost) } : {}),
      is_available_for_purchase: row.is_available_for_purchase,
    }));
}
