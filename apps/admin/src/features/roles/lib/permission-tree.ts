import type { Permission } from '@commerce/contracts';

/** The codes implied by `selected` through the catalog's `implies` lists, selected ones excluded. */
export function impliedBy(selected: ReadonlySet<string>, catalog: readonly Permission[]) {
  const byCode = new Map(catalog.map((permission) => [permission.code, permission]));
  const implied = new Map<string, string>();
  const queue = [...selected].map((code): [string, string] => [code, code]);
  for (let item = queue.pop(); item !== undefined; item = queue.pop()) {
    const [code, source] = item;
    for (const next of byCode.get(code)?.implies ?? []) {
      if (selected.has(next) || implied.has(next)) continue;
      implied.set(next, source);
      queue.push([next, source]);
    }
  }
  return implied;
}

/** Permissions of the catalog a role of this level can hold, grouped by `group_key` in catalog order. */
export function groupFor(level: 'org' | 'store', catalog: readonly Permission[]) {
  const scope = level === 'org' ? 'org' : 'environment';
  const groups = new Map<string, Permission[]>();
  for (const permission of [...catalog].sort((a, b) => a.sort - b.sort)) {
    if (permission.scope !== scope || !permission.is_grantable_to_users) continue;
    groups.set(permission.group_key, [...(groups.get(permission.group_key) ?? []), permission]);
  }
  return groups;
}
