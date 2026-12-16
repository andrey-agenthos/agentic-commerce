import { DEFAULT_PACKAGE_WALL_MM } from '@commerce/contracts';
import { ONE } from './money.js';

// F17 §8.7 simple box packing (slice F17.5), pure: a deterministic first-fit-decreasing estimate
// of the parcels of a cart, their sizes and gross weights. Not a physical optimizer; staff
// override the parcels when they buy a label. Lengths are mm and weights grams, in 4-decimal units.

/** Three sides, longest first. */
export type Sides = [bigint, bigint, bigint];
/** Three side limits, longest first; null = unbounded. */
export type Limits = [bigint | null, bigint | null, bigint | null];

/** An active `shipping_package` as the packer sees it. */
export type PackageCfg = {
  id: string;
  name: string;
  inner: Sides;
  /** Outer sides (entered, or inner + 2 × wall). */
  outer: Sides;
  tare: bigint;
  /** Maximum gross weight, or null. */
  max_weight: bigint | null;
  is_default: boolean;
  sort: number;
};

export type PackUnit = { variant_id: string; weight: bigint; dims: Sides | null };

export type PackedParcel = {
  /** The package, or null for a virtual box (parcel limits, the item itself, or unbounded). */
  package: PackageCfg | null;
  /** Outer sides: the package's, or the bounding sides of the contents for a virtual box. */
  outer: Sides | null;
  gross_weight: bigint;
  /** Σ unit volumes in mm³ (4-decimal units) of the units with known sides. */
  content_volume: bigint;
  items: { variant_id: string; quantity: number }[];
  dimensions_unknown: boolean;
};

export type PackResult =
  | { ok: true; parcels: PackedParcel[]; tare: bigint; dimensions_unknown: boolean }
  | { ok: false; code: 'ITEM_TOO_LARGE'; variant_id: string };

/** Fill factor of a real package (§8.7 FILL_FACTOR 0.85), in percent. */
const FILL_PERCENT = 85n;
const WALL = BigInt(DEFAULT_PACKAGE_WALL_MM) * ONE;

/** mm³ of three sides, in 4-decimal units. */
export const volumeOf = (sides: Sides): bigint => (sides[0] * sides[1] * sides[2]) / (ONE * ONE);

export const sortDesc = (sides: readonly bigint[]): Sides =>
  [...sides].sort((a, b) => (a < b ? 1 : a > b ? -1 : 0)) as Sides;

/** The outer sides of a package: as entered, or inner + 2 × 5 mm wall (§5.11). */
export function outerOf(inner: Sides, outer: Sides | null): Sides {
  return outer ?? (inner.map((side) => side + 2n * WALL) as Sides);
}

type Box = {
  package: PackageCfg | null;
  inner: Limits;
  /** Inner volume, null = unbounded. */
  volume: bigint | null;
  fill: bigint;
  /** Payload = maximum gross weight − tare, null = unbounded. */
  payload: bigint | null;
  tare: bigint;
  /** Holds one unit only (a virtual box cut to the item, E8). */
  single: boolean;
};

const fitsSides = (sides: Sides, inner: Limits) =>
  sides.every((side, index) => {
    const limit = inner[index];
    return limit === null || limit === undefined || side <= limit;
  });

const roomFor = (box: Box, used: bigint, extra: bigint) =>
  box.volume === null || (used + extra) * 100n <= box.volume * box.fill;

const carries = (box: Box, load: bigint, extra: bigint) =>
  box.payload === null || load + extra <= box.payload;

function boxOf(pkg: PackageCfg): Box {
  const volume = volumeOf(pkg.inner);
  return {
    package: pkg,
    inner: pkg.inner,
    volume,
    fill: FILL_PERCENT,
    payload: pkg.max_weight === null ? null : pkg.max_weight - pkg.tare,
    tare: pkg.tare,
    single: false,
  };
}

/** A virtual box of the method's parcel limits (or unbounded): no fill factor, no tare. */
function virtualBox(limits: Limits): Box {
  const known = limits.every((side) => side !== null);
  return {
    package: null,
    inner: limits,
    volume: known ? volumeOf(limits as Sides) : null,
    fill: 100n,
    payload: null,
    tare: 0n,
    single: false,
  };
}

/** Does the package (outer sides) stay within the method's parcel limits? */
const withinLimits = (pkg: PackageCfg, limits: Limits) => fitsSides(pkg.outer, limits);

type Open = {
  box: Box;
  units: PackUnit[];
  used: bigint;
  load: bigint;
  dimensions_unknown: boolean;
};

/**
 * §8.7 `pack(profile, m?)`. `packages` are the active packages; `limits` the method's parcel
 * limits (longest first). Units that fit no package go into a virtual box of the limits (a
 * method with limits) or of their own size (E8); with no packages and no limits the cart is one
 * unbounded parcel. `ITEM_TOO_LARGE` only when a unit exceeds the method's limits.
 */
export function pack(
  units: readonly PackUnit[],
  packages: readonly PackageCfg[],
  limits: Limits = [null, null, null],
): PackResult {
  const limited = limits.some((side) => side !== null);
  const boxes = packages
    .filter((pkg) => withinLimits(pkg, limits))
    .sort((a, b) => {
      const va = volumeOf(a.inner);
      const vb = volumeOf(b.inner);
      return va < vb ? -1 : va > vb ? 1 : a.sort - b.sort;
    })
    .map(boxOf);
  const fallback: Box | null = limited
    ? virtualBox(limits)
    : boxes.length === 0
      ? virtualBox([null, null, null])
      : null;

  const known = units
    .filter((unit) => unit.dims !== null)
    .sort((a, b) => {
      const va = volumeOf(a.dims as Sides);
      const vb = volumeOf(b.dims as Sides);
      if (va !== vb) return va < vb ? 1 : -1;
      const la = (a.dims as Sides)[0];
      const lb = (b.dims as Sides)[0];
      if (la !== lb) return la < lb ? 1 : -1;
      return a.variant_id < b.variant_id ? -1 : a.variant_id > b.variant_id ? 1 : 0;
    });
  const unknown = units.filter((unit) => unit.dims === null);

  const parcels: Open[] = [];
  // Parcels only fill up, so an identical unit never fits a parcel an earlier copy skipped.
  const startOf = new Map<string, number>();
  const add = (parcel: Open, unit: PackUnit, volume: bigint) => {
    parcel.units.push(unit);
    parcel.used += volume;
    parcel.load += unit.weight;
  };

  for (const unit of known) {
    const dims = unit.dims as Sides;
    const volume = volumeOf(dims);
    const key = `k:${unit.variant_id}:${dims.join('x')}:${unit.weight.toString()}`;
    let placed = false;
    for (let index = startOf.get(key) ?? 0; index < parcels.length; index += 1) {
      const parcel = parcels[index] as Open;
      if (
        !parcel.box.single &&
        fitsSides(dims, parcel.box.inner) &&
        roomFor(parcel.box, parcel.used, volume) &&
        carries(parcel.box, parcel.load, unit.weight)
      ) {
        add(parcel, unit, volume);
        startOf.set(key, index);
        placed = true;
        break;
      }
    }
    if (placed) continue;
    let box = boxes.find(
      (candidate) =>
        fitsSides(dims, candidate.inner) &&
        roomFor(candidate, 0n, volume) &&
        carries(candidate, 0n, unit.weight),
    );
    if (!box && fallback && fitsSides(dims, fallback.inner)) box = fallback;
    if (!box && limited) return { ok: false, code: 'ITEM_TOO_LARGE', variant_id: unit.variant_id };
    // E8: no package holds it and the method has no limits: the item ships as its own parcel.
    box ??= { ...virtualBox(dims), single: true };
    const parcel: Open = { box, units: [], used: 0n, load: 0n, dimensions_unknown: false };
    add(parcel, unit, volume);
    parcels.push(parcel);
    startOf.set(key, parcels.length - 1);
  }

  const defaultBox = boxes.find((box) => box.package?.is_default === true) ?? boxes[0] ?? fallback;
  for (const unit of unknown) {
    const key = `u:${unit.variant_id}:${unit.weight.toString()}`;
    let placed = false;
    for (let index = startOf.get(key) ?? 0; index < parcels.length; index += 1) {
      const parcel = parcels[index] as Open;
      if (!parcel.box.single && carries(parcel.box, parcel.load, unit.weight)) {
        add(parcel, unit, 0n);
        parcel.dimensions_unknown = true;
        startOf.set(key, index);
        placed = true;
        break;
      }
    }
    if (placed) continue;
    const parcel: Open = {
      box: defaultBox ?? virtualBox([null, null, null]),
      units: [],
      used: 0n,
      load: 0n,
      dimensions_unknown: true,
    };
    add(parcel, unit, 0n);
    parcels.push(parcel);
    startOf.set(key, parcels.length - 1);
  }

  // Downsize each package parcel to the smallest package that still holds its contents (a parcel
  // with units of unknown size keeps its package).
  for (const parcel of parcels) {
    if (parcel.box.package === null || parcel.dimensions_unknown) continue;
    const sides = boundingSides(parcel.units);
    const smaller = boxes.find(
      (candidate) =>
        (sides === null || fitsSides(sides, candidate.inner)) &&
        roomFor(candidate, 0n, parcel.used) &&
        carries(candidate, 0n, parcel.load),
    );
    if (smaller) parcel.box = smaller;
  }

  const out = parcels.map((parcel): PackedParcel => {
    const items = new Map<string, number>();
    for (const unit of parcel.units) {
      items.set(unit.variant_id, (items.get(unit.variant_id) ?? 0) + 1);
    }
    return {
      package: parcel.box.package,
      outer: parcel.box.package ? parcel.box.package.outer : boundingSides(parcel.units),
      gross_weight: parcel.load + parcel.box.tare,
      content_volume: parcel.used,
      items: [...items].map(([variant_id, quantity]) => ({ variant_id, quantity })),
      dimensions_unknown: parcel.dimensions_unknown,
    };
  });
  return {
    ok: true,
    parcels: out,
    tare: parcels.reduce((sum, parcel) => sum + parcel.box.tare, 0n),
    dimensions_unknown: out.some((parcel) => parcel.dimensions_unknown),
  };
}

/** The per-side maximum of the units with known sides (longest first), or null. */
function boundingSides(units: readonly PackUnit[]): Sides | null {
  let out: Sides | null = null;
  for (const unit of units) {
    if (!unit.dims) continue;
    out = out
      ? (out.map((side, index) => {
          const other = (unit.dims as Sides)[index] as bigint;
          return side > other ? side : other;
        }) as Sides)
      : [...unit.dims];
  }
  return out;
}

/** Grams of dimensional weight of mm³ (4-decimal units) for a divisor in cm³/kg, rounded up. */
export function volumetricGrams(volume: bigint, divisor: number): bigint {
  // mm³ → cm³ is /1000 and kg → g is ×1000: grams = mm³ / divisor; carriers round up to whole grams.
  const grams = volume / BigInt(divisor);
  return ((grams + ONE - 1n) / ONE) * ONE;
}
