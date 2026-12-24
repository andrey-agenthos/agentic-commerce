// F25 8.5: the three-way merge behind optimistic-lock conflicts. Pure, so the rules are tested alone.

export type FormValues = Readonly<Record<string, unknown>>;

export function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  return keysA.every(
    (key) =>
      Object.hasOwn(b, key) &&
      deepEqual((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]),
  );
}

/** Top-level fields whose value differs between two snapshots (the dirty fields, F25 12.8). */
export function changedFields(base: FormValues, values: FormValues): string[] {
  const keys = new Set([...Object.keys(base), ...Object.keys(values)]);
  return [...keys].filter((key) => !deepEqual(base[key], values[key]));
}

export type MergeResult = {
  /** Fields both sides changed to different values: the user decides. */
  conflicts: string[];
  /** Fields only they changed: taken from theirs without asking. */
  autoMerged: string[];
  /** `mine` with the auto-merged fields applied; conflicting fields keep `mine` until resolved. */
  merged: Record<string, unknown>;
};

/** As a `rowKeys` value: the field is an object whose entries merge one by one, by their key. */
export const MAP_ENTRIES = '*';

type Rows = readonly Record<string, unknown>[];

/**
 * Collections are compared per row key (variant rows, metadata rows): a row only conflicts when
 * both sides changed that same row differently. Returns the merged rows, or null on conflict.
 */
function mergeRows(base: Rows, mine: Rows, theirs: Rows, rowKey: string): Rows | null {
  const index = (rows: Rows) => new Map(rows.map((row) => [String(row[rowKey]), row]));
  const baseRows = index(base);
  const mineRows = index(mine);
  const theirRows = index(theirs);
  const order = [...mineRows.keys(), ...[...theirRows.keys()].filter((key) => !mineRows.has(key))];
  const result: Record<string, unknown>[] = [];
  for (const key of order) {
    const b = baseRows.get(key);
    const m = mineRows.get(key);
    const t = theirRows.get(key);
    const mineChanged = !deepEqual(b, m);
    const theirsChanged = !deepEqual(b, t);
    let picked = m;
    if (mineChanged && theirsChanged && !deepEqual(m, t)) return null;
    if (theirsChanged && !mineChanged) picked = t;
    if (picked) result.push(picked);
  }
  return result;
}

/**
 * `base` is the snapshot the form loaded, `mine` what the user typed, `theirs` the server's latest.
 * `rowKeys` names the identity field of collections that merge row by row.
 */
export function threeWayMerge(
  base: FormValues,
  mine: FormValues,
  theirs: FormValues,
  rowKeys: Readonly<Record<string, string>> = {},
): MergeResult {
  const conflicts: string[] = [];
  const autoMerged: string[] = [];
  const merged: Record<string, unknown> = { ...mine };
  const keys = new Set([...Object.keys(base), ...Object.keys(mine), ...Object.keys(theirs)]);
  for (const field of keys) {
    const mineChanged = !deepEqual(base[field], mine[field]);
    const theirsChanged = !deepEqual(base[field], theirs[field]);
    if (!theirsChanged) continue;
    if (!mineChanged) {
      merged[field] = theirs[field];
      autoMerged.push(field);
      continue;
    }
    if (deepEqual(mine[field], theirs[field])) continue;
    const rowKey = rowKeys[field];
    if (rowKey === MAP_ENTRIES) {
      const entries = (from: FormValues): Rows =>
        Object.entries((from[field] ?? {}) as FormValues).map(([key, value]) => ({ key, value }));
      const rows = mergeRows(entries(base), entries(mine), entries(theirs), 'key');
      if (rows) {
        merged[field] = Object.fromEntries(rows.map((row) => [row['key'], row['value']]));
        autoMerged.push(field);
        continue;
      }
    }
    if (
      rowKey &&
      Array.isArray(base[field]) &&
      Array.isArray(mine[field]) &&
      Array.isArray(theirs[field])
    ) {
      const rows = mergeRows(
        base[field] as Rows,
        mine[field] as Rows,
        theirs[field] as Rows,
        rowKey,
      );
      if (rows) {
        merged[field] = rows;
        autoMerged.push(field);
        continue;
      }
    }
    conflicts.push(field);
  }
  return { conflicts, autoMerged, merged };
}
