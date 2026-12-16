import { encodePublicId, type Packing, type ShippingPackage } from '@commerce/contracts';
import { db, sql, type schema } from '@commerce/db';
import {
  billableWeight,
  divisorOf,
  packFor,
  parcelVolumetric,
  unitsOf,
  type MethodCfg,
  type Profile,
} from '../engine.js';
import { formatDecimal, parseDecimal } from '../money.js';
import {
  outerOf,
  pack,
  sortDesc,
  type PackageCfg,
  type PackResult,
  type Sides,
} from '../packing.js';

// F17.5 shipping packages: what the packer reads (§8.7) and how packages and packings are shown.

export type PackageRow = schema.ShippingPackageRow;

export const pkgId = (id: string) => encodePublicId('pkg', id);

const sidesOf = (l: string, w: string, h: string): Sides =>
  sortDesc([parseDecimal(l), parseDecimal(w), parseDecimal(h)]);

/** The packer's view of a package row. */
export function packageCfg(row: PackageRow): PackageCfg {
  const inner = sidesOf(row.inner_length_mm, row.inner_width_mm, row.inner_height_mm);
  const outer =
    row.outer_length_mm !== null && row.outer_width_mm !== null && row.outer_height_mm !== null
      ? sidesOf(row.outer_length_mm, row.outer_width_mm, row.outer_height_mm)
      : null;
  return {
    id: row.id,
    name: row.name,
    inner,
    outer: outerOf(inner, outer),
    tare: parseDecimal(row.tare_weight_grams),
    max_weight: row.max_weight_grams === null ? null : parseDecimal(row.max_weight_grams),
    is_default: row.is_default,
    sort: row.sort,
  };
}

/** The active packages of the scoped environment, in packing order. */
export async function loadPackages(): Promise<PackageCfg[]> {
  const rows = await db.execute<PackageRow>(
    sql`select * from shipping_package where is_active order by sort, lower(name), id`,
  );
  return rows.rows.map(packageCfg);
}

const mm = (value: string) => formatDecimal(parseDecimal(value), 2);
const grams = (value: string) => formatDecimal(parseDecimal(value), 3);

export function presentPackage(row: PackageRow): ShippingPackage {
  return {
    id: pkgId(row.id),
    name: row.name,
    type: row.type,
    inner: {
      length_mm: mm(row.inner_length_mm),
      width_mm: mm(row.inner_width_mm),
      height_mm: mm(row.inner_height_mm),
    },
    outer:
      row.outer_length_mm !== null && row.outer_width_mm !== null && row.outer_height_mm !== null
        ? {
            length_mm: mm(row.outer_length_mm),
            width_mm: mm(row.outer_width_mm),
            height_mm: mm(row.outer_height_mm),
          }
        : null,
    tare_weight_grams: grams(row.tare_weight_grams),
    max_weight_grams: row.max_weight_grams === null ? null : grams(row.max_weight_grams),
    carrier_package_codes: row.carrier_package_codes,
    is_default: row.is_default,
    is_active: row.is_active,
    sort: row.sort,
    metadata: row.metadata,
    private_metadata: row.private_metadata,
    version: row.version,
    created_at: new Date(row.created_at).toISOString(),
    updated_at: new Date(row.updated_at).toISOString(),
  };
}

const weight = (units: bigint) => formatDecimal(units, 3);
const side = (units: bigint) => formatDecimal(units, 2);

/**
 * §8.6–8.7 the packing of a cart as the contract shows it: for a method (its limits, divisor and
 * dimensional weight) or, without one, into the packages with no limits.
 */
export function presentPacking(profile: Profile, method?: MethodCfg | null): Packing {
  const result: PackResult = method
    ? packFor(method, profile)
    : pack(unitsOf(profile), profile.packages);
  const actual = weight(profile.actual_weight);
  if (!result.ok) {
    return {
      parcel_count: 0,
      parcels: [],
      actual_weight_grams: actual,
      billable_weight_grams: actual,
      tare_weight_grams: weight(0n),
      dimensions_unknown: profile.dimensions_unknown,
      error: { code: 'ITEM_TOO_LARGE', variant_id: encodePublicId('var', result.variant_id) },
    };
  }
  const dimensional = method?.use_dimensional_weight === true;
  const divisor = method ? divisorOf(method) : 0;
  // A method that does not pack (§8.6 `needs_packing`) bills the actual weight.
  const billable = method ? billableWeight(method, profile) : profile.actual_weight + result.tare;
  return {
    parcel_count: result.parcels.length,
    parcels: result.parcels.map((parcel) => ({
      package_id: parcel.package ? pkgId(parcel.package.id) : null,
      package_name: parcel.package?.name ?? null,
      outer_mm: parcel.outer
        ? [side(parcel.outer[0]), side(parcel.outer[1]), side(parcel.outer[2])]
        : null,
      gross_weight_grams: weight(parcel.gross_weight),
      volumetric_weight_grams: dimensional ? weight(parcelVolumetric(parcel, divisor)) : null,
      items: parcel.items.map((item) => ({
        variant_id: encodePublicId('var', item.variant_id),
        quantity: item.quantity,
      })),
      dimensions_unknown: parcel.dimensions_unknown,
    })),
    actual_weight_grams: actual,
    billable_weight_grams: weight(billable),
    tare_weight_grams: weight(result.tare),
    dimensions_unknown: result.dimensions_unknown,
    error: null,
  };
}
