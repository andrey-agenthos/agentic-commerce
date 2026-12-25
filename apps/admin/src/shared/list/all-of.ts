/**
 * The `filter` of a list operation from its conditions by field; undefined without any. The API
 * takes one key per level (F04 §8.10), so several conditions go into `and`.
 */
export function allOf(
  conditions: Readonly<Record<string, unknown>>,
): Record<string, unknown> | undefined {
  const list = Object.entries(conditions).map(([field, condition]) => ({ [field]: condition }));
  return list.length > 1 ? { and: list } : list[0];
}
