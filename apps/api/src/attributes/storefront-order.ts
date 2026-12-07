import type { schema } from '@commerce/db';

// F06 §8.16: the order a storefront shows predefined values in.

/** A value as the ordering sees it. */
export type Translated<T> = T & { sortOrder: number; numeric?: number | null };

const SIZES = ['xxs', 'xs', 's', 'm', 'l', 'xl', '2xl', '3xl', '4xl', '5xl'];
const SIZE_ALIASES: Record<string, string> = { xxl: '2xl', xxxl: '3xl' };

/** Position of a clothing size in the size-aware table, or undefined for any other text. */
const sizeRank = (name: string): number | undefined => {
  const key = name.trim().toLowerCase();
  const index = SIZES.indexOf(SIZE_ALIASES[key] ?? key);
  return index === -1 ? undefined : index;
};

/** Splits into digit and non-digit runs and compares digits numerically ("size 2" < "size 10"). */
function naturalCompare(a: string, b: string): number {
  const parts = (text: string) => text.toLowerCase().match(/\d+|\D+/g) ?? [];
  const left = parts(a);
  const right = parts(b);
  for (let i = 0; i < Math.min(left.length, right.length); i += 1) {
    const x = left[i] ?? '';
    const y = right[i] ?? '';
    const bothNumbers = /^\d/.test(x) && /^\d/.test(y);
    const order = bothNumbers ? Number(x) - Number(y) : x.localeCompare(y);
    if (order !== 0) return order;
  }
  return left.length - right.length;
}

/** `manual` keeps `sort_order`; `alphabetical` sorts by the name in the locale; `numeric_aware` is §8.16. */
export function orderValues<T extends { name: string }>(
  items: readonly Translated<T>[],
  sort: schema.ValueSort,
  locale: string | undefined,
): Translated<T>[] {
  const copy = [...items];
  const manual = (a: Translated<T>, b: Translated<T>) => a.sortOrder - b.sortOrder;
  if (sort === 'alphabetical') {
    return copy.sort(
      (a, b) => a.name.localeCompare(b.name, locale, { sensitivity: 'base' }) || manual(a, b),
    );
  }
  if (sort === 'numeric_aware') {
    return copy.sort((a, b) => {
      if (
        a.numeric !== undefined &&
        a.numeric !== null &&
        b.numeric !== undefined &&
        b.numeric !== null &&
        a.numeric !== b.numeric
      ) {
        return a.numeric - b.numeric;
      }
      const ra = sizeRank(a.name);
      const rb = sizeRank(b.name);
      if (ra !== undefined && rb !== undefined) return ra - rb;
      return naturalCompare(a.name, b.name) || manual(a, b);
    });
  }
  return copy.sort(manual);
}

/** The translation of `locale`, case-insensitively. */
export const pickTranslation = <T extends { locale: string }>(
  rows: readonly T[],
  locale: string | undefined,
): T | undefined =>
  locale === undefined
    ? undefined
    : rows.find((row) => row.locale.toLowerCase() === locale.toLowerCase());
