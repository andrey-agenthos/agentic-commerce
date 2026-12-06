const DECIMAL = /^\d+(\.\d{1,2})?$/;

/** A price with at most two decimals (the grid rule of §12.3.4). */
export function isPrice(value: string): boolean {
  return value === '' || DECIMAL.test(value);
}

/** Margin of a price over its cost, in percent with one decimal; null when it cannot be computed. */
export function marginPercent(price: string, cost: string): number | null {
  const p = Number(price);
  const c = Number(cost);
  if (price === '' || cost === '' || !Number.isFinite(p) || !Number.isFinite(c) || p <= 0)
    return null;
  return Math.round(((p - c) / p) * 1000) / 10;
}

/** Warnings of a price row: compare-at not above the price, price below cost. */
export function priceWarnings(row: { price: string; compare_at: string; cost: string }): {
  compareLow: boolean;
  belowCost: boolean;
} {
  const price = Number(row.price);
  return {
    compareLow: row.compare_at !== '' && row.price !== '' && Number(row.compare_at) <= price,
    belowCost: row.cost !== '' && row.price !== '' && price < Number(row.cost),
  };
}
