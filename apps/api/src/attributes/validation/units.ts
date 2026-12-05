import type { schema } from '@commerce/db';
import { add, cmp, decimal, div, mul, round, sub, toFixed, type Decimal } from './decimal.js';

// The unit catalog of F06 §5.13.7: code → factor to the base unit of its system, symbols (§8.4)
// and the metric / imperial display mapping. Temperature is affine, so it has its own formulas.

type UnitSystem = schema.UnitSystem;
export type CatalogSystem = Exclude<UnitSystem, 'none' | 'custom'>;

const FACTORS: Record<CatalogSystem, { base: string; factors: Record<string, string> }> = {
  weight: {
    base: 'g',
    factors: {
      mg: '0.001',
      g: '1',
      kg: '1000',
      t: '1000000',
      oz: '28.349523125',
      lb: '453.59237',
      st: '6350.29318',
    },
  },
  length: {
    base: 'mm',
    factors: {
      mm: '1',
      cm: '10',
      dm: '100',
      m: '1000',
      km: '1000000',
      in: '25.4',
      ft: '304.8',
      yd: '914.4',
      mi: '1609344',
    },
  },
  area: {
    base: 'mm2',
    factors: {
      mm2: '1',
      cm2: '100',
      dm2: '10000',
      m2: '1000000',
      ha: '10000000000',
      km2: '1000000000000',
      in2: '645.16',
      ft2: '92903.04',
      yd2: '836127.36',
      acre: '4046856422.4',
    },
  },
  volume: {
    base: 'ml',
    factors: {
      ml: '1',
      cl: '10',
      dl: '100',
      l: '1000',
      m3: '1000000',
      cm3: '1',
      tsp: '4.92892159375',
      tbsp: '14.78676478125',
      fl_oz: '29.5735295625',
      cup: '236.5882365',
      pt: '473.176473',
      qt: '946.352946',
      gal: '3785.411784',
      ft3: '28316.846592',
      in3: '16.387064',
    },
  },
  temperature: { base: 'c', factors: { c: '1', f: '1', k: '1' } },
  time: {
    base: 's',
    factors: {
      ms: '0.001',
      s: '1',
      min: '60',
      h: '3600',
      day: '86400',
      week: '604800',
      month: '2629746',
      year: '31556952',
    },
  },
  data_size: {
    base: 'b',
    factors: {
      b: '1',
      kb: '1000',
      mb: '1000000',
      gb: '1000000000',
      tb: '1000000000000',
      kib: '1024',
      mib: '1048576',
      gib: '1073741824',
      tib: '1099511627776',
    },
  },
};

const SYMBOLS: Record<string, string> = {
  g: 'g',
  kg: 'kg',
  mg: 'mg',
  t: 't',
  oz: 'oz',
  lb: 'lb',
  st: 'st',
  mm: 'mm',
  cm: 'cm',
  dm: 'dm',
  m: 'm',
  km: 'km',
  in: 'in',
  ft: 'ft',
  yd: 'yd',
  mi: 'mi',
  mm2: 'mm²',
  cm2: 'cm²',
  dm2: 'dm²',
  m2: 'm²',
  ha: 'ha',
  km2: 'km²',
  in2: 'in²',
  ft2: 'ft²',
  yd2: 'yd²',
  acre: 'ac',
  ml: 'ml',
  cl: 'cl',
  dl: 'dl',
  l: 'l',
  m3: 'm³',
  cm3: 'cm³',
  tsp: 'tsp',
  tbsp: 'tbsp',
  fl_oz: 'fl oz',
  cup: 'cup',
  pt: 'pt',
  qt: 'qt',
  gal: 'gal',
  ft3: 'ft³',
  in3: 'in³',
  c: '°C',
  f: '°F',
  k: 'K',
  ms: 'ms',
  s: 's',
  min: 'min',
  h: 'h',
  day: 'd',
  week: 'wk',
  month: 'mo',
  year: 'yr',
  b: 'B',
  kb: 'kB',
  mb: 'MB',
  gb: 'GB',
  tb: 'TB',
  kib: 'KiB',
  mib: 'MiB',
  gib: 'GiB',
  tib: 'TiB',
};

export function isCatalogSystem(system: UnitSystem): system is CatalogSystem {
  return system !== 'none' && system !== 'custom';
}

export const unitsOf = (system: CatalogSystem): string[] => Object.keys(FACTORS[system].factors);
export const baseUnitOf = (system: CatalogSystem): string => FACTORS[system].base;
export const hasUnit = (system: CatalogSystem, unit: string): boolean =>
  Object.hasOwn(FACTORS[system].factors, unit);
export const symbolOf = (unit: string): string => SYMBOLS[unit] ?? unit;

const SCALE = 12;
const BASE_SCALE = 9;
const factor = (system: CatalogSystem, unit: string): Decimal =>
  decimal(FACTORS[system].factors[unit] ?? '1');

const toCelsius = (value: Decimal, unit: string): Decimal => {
  if (unit === 'f') return div(mul(sub(value, decimal(32)), decimal(5)), decimal(9), SCALE);
  if (unit === 'k') return sub(value, decimal('273.15'));
  return value;
};
const fromCelsius = (value: Decimal, unit: string): Decimal => {
  if (unit === 'f') return add(div(mul(value, decimal(9)), decimal(5), SCALE), decimal(32));
  if (unit === 'k') return add(value, decimal('273.15'));
  return value;
};

/** The value in the base unit of the system, rounded to the 9 places `numeric_value_base` stores. */
export function toBase(value: Decimal, system: CatalogSystem, unit: string): Decimal {
  const base = system === 'temperature' ? toCelsius(value, unit) : mul(value, factor(system, unit));
  return round(base, BASE_SCALE);
}

/** `value` in `from` expressed in `to`, rounded half up to `scale` places. */
export function convert(
  value: Decimal,
  system: CatalogSystem,
  from: string,
  to: string,
  scale: number,
): Decimal {
  if (from === to) return round(value, scale);
  if (system === 'temperature') return round(fromCelsius(toCelsius(value, from), to), scale);
  return round(div(mul(value, factor(system, from)), factor(system, to), SCALE), scale);
}

/** The unit a storefront shows when it asks for `metric` or `imperial` (§5.13.7 table). */
export function displayUnitFor(
  system: CatalogSystem,
  base: Decimal,
  mode: 'metric' | 'imperial',
): string {
  const below = (limit: string) => cmp(base, decimal(limit)) < 0;
  switch (system) {
    case 'weight':
      return mode === 'metric' ? (below('1000') ? 'g' : 'kg') : below('453.59237') ? 'oz' : 'lb';
    case 'length':
      if (mode === 'imperial') return below('304.8') ? 'in' : 'ft';
      return below('10') ? 'mm' : below('1000') ? 'cm' : 'm';
    case 'area':
      return mode === 'metric'
        ? below('1000000')
          ? 'cm2'
          : 'm2'
        : below('92903.04')
          ? 'in2'
          : 'ft2';
    case 'volume':
      return mode === 'metric' ? (below('1000') ? 'ml' : 'l') : below('3785.41') ? 'fl_oz' : 'gal';
    case 'temperature':
      return mode === 'metric' ? 'c' : 'f';
    case 'time':
    case 'data_size':
      return baseUnitOf(system);
  }
}

/** `15.6 in`, `500 ml`, `12 months` (custom), or the bare number (none). */
export function formatWithUnit(
  value: Decimal,
  decimalPlaces: number,
  system: UnitSystem,
  unit: string | null,
  unitLabel: string | null,
): string {
  const text = toFixed(value, decimalPlaces);
  if (system === 'none') return text;
  if (system === 'custom') return unitLabel ? `${text} ${unitLabel}` : text;
  return unit ? `${text} ${symbolOf(unit)}` : text;
}
