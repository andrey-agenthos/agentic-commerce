import type { ProductType } from '@commerce/contracts';
import { convertUnit } from '../../attributes';

/** The General card of the product type editor (F06 §12.6), in the store's units. */
export type TypeValues = {
  name: string;
  slug: string;
  description: string;
  kind: ProductType['kind'];
  has_variants: boolean;
  is_shipping_required: boolean;
  tax_class_id: string;
  weight: string;
  length: string;
  width: string;
  height: string;
  /** '' = store default. */
  track_inventory: '' | 'yes' | 'no';
  variant_name_template: string;
  sku_template: string;
  external_reference: string;
};

export type StoreUnits = { weight: string; dimension: string };

const fromBase = (value: string | null, base: string, unit: string, system: string) =>
  value === null ? '' : (convertUnit(Number(value), base, unit, system, 3) ?? value);
const toBase = (value: string, unit: string, base: string, system: string) => {
  if (value.trim() === '') return null;
  const converted = convertUnit(Number(value.replace(',', '.')), unit, base, system, 3);
  return converted === null ? null : Number(converted);
};

export function toValues(type: ProductType, units: StoreUnits): TypeValues {
  return {
    name: type.name,
    slug: type.slug,
    description: type.description ?? '',
    kind: type.kind,
    has_variants: type.has_variants,
    is_shipping_required: type.is_shipping_required,
    tax_class_id: type.tax_class?.id ?? '',
    weight: fromBase(type.default_weight_grams, 'g', units.weight, 'weight'),
    length: fromBase(type.default_length_mm, 'mm', units.dimension, 'length'),
    width: fromBase(type.default_width_mm, 'mm', units.dimension, 'length'),
    height: fromBase(type.default_height_mm, 'mm', units.dimension, 'length'),
    track_inventory:
      type.track_inventory_default === null ? '' : type.track_inventory_default ? 'yes' : 'no',
    variant_name_template: type.variant_name_template ?? '',
    sku_template: type.sku_template ?? '',
    external_reference: type.external_reference ?? '',
  };
}

const orNull = (value: string) => (value.trim() === '' ? null : value.trim());

/** The `product_type.update` fields of the General card. */
export function updatePayload(values: TypeValues, units: StoreUnits) {
  const neverShipped = values.kind === 'digital' || values.kind === 'service';
  return {
    name: values.name.trim(),
    slug: values.slug.trim(),
    description: orNull(values.description),
    kind: values.kind,
    has_variants: values.has_variants,
    is_shipping_required: neverShipped ? false : values.is_shipping_required,
    tax_class_id: orNull(values.tax_class_id),
    default_weight_grams: toBase(values.weight, units.weight, 'g', 'weight'),
    default_length_mm: toBase(values.length, units.dimension, 'mm', 'length'),
    default_width_mm: toBase(values.width, units.dimension, 'mm', 'length'),
    default_height_mm: toBase(values.height, units.dimension, 'mm', 'length'),
    track_inventory_default:
      values.kind === 'service'
        ? false
        : values.track_inventory === ''
          ? null
          : values.track_inventory === 'yes',
    variant_name_template: orNull(values.variant_name_template),
    sku_template: orNull(values.sku_template),
    external_reference: orNull(values.external_reference),
  };
}

const SKU_TOKENS = ['product_slug', 'product_code', 'brand_slug', 'seq'];
const MODIFIER = /^(upper|lower|trunc:\d+)$/;

export type TemplateProblem =
  { kind: 'unknown_token'; token: string } | { kind: 'not_option'; slug: string };

/**
 * Checks the tokens of a template against the type's options (§8.13, §8.14) so the editor can
 * say "Unknown token {x}." before saving; the server validates again (`invalid_template`).
 */
export function checkTemplate(
  template: string,
  options: readonly string[],
  allSlugs: readonly string[],
  sku: boolean,
): TemplateProblem | null {
  for (const match of template.matchAll(/\{([^}]*)\}/g)) {
    const [body = '', ...modifiers] = (match[1] ?? '').split('|');
    const token = body.trim();
    if (modifiers.some((modifier) => !MODIFIER.test(modifier)) && sku) {
      return { kind: 'unknown_token', token: match[0] };
    }
    if (token === 'sku' && !sku) continue;
    if (sku && (SKU_TOKENS.includes(token) || /^(seq|random):\d+$/.test(token))) continue;
    const slug = sku ? token.replace(/^(attr|attr_code):/, '') : token;
    if (options.includes(slug)) continue;
    if (allSlugs.includes(slug)) return { kind: 'not_option', slug };
    return { kind: 'unknown_token', token: match[0] };
  }
  return null;
}

/** The template with every option token replaced by a sample ("Navy / M"). */
export function previewTemplate(template: string, samples: Readonly<Record<string, string>>) {
  return template
    .replace(/\{([^}|]*)(\|[^}]*)?\}/g, (whole, token: string) => samples[token.trim()] ?? whole)
    .trim();
}
