export type WeightUnit = 'g' | 'kg' | 'lb' | 'oz';
export type DimensionUnit = 'mm' | 'cm' | 'm' | 'in' | 'ft';

const GRAMS: Record<WeightUnit, number> = { g: 1, kg: 1000, lb: 453.592_37, oz: 28.349_523_125 };
const MM: Record<DimensionUnit, number> = { mm: 1, cm: 10, m: 1000, in: 25.4, ft: 304.8 };

export const WEIGHT_UNITS = ['g', 'kg', 'lb', 'oz'] as const;
export const DIMENSION_UNITS = ['mm', 'cm', 'm', 'in', 'ft'] as const;

/** Trims float noise: at most `places` decimals and no trailing zeros. */
function tidy(value: number, places: number): string {
  return String(Number(value.toFixed(places)));
}

export function gramsToUnit(grams: string | null, unit: WeightUnit): string {
  return grams === null || grams === '' ? '' : tidy(Number(grams) / GRAMS[unit], 3);
}

export function mmToUnit(mm: string | null, unit: DimensionUnit): string {
  return mm === null || mm === '' ? '' : tidy(Number(mm) / MM[unit], 3);
}

export function isWeightUnit(value: string): value is WeightUnit {
  return (WEIGHT_UNITS as readonly string[]).includes(value);
}

export function isDimensionUnit(value: string): value is DimensionUnit {
  return (DIMENSION_UNITS as readonly string[]).includes(value);
}
