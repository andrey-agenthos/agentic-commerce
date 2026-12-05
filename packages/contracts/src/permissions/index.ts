export * from './catalog.generated.js';
import {
  PERMISSION_CATALOG,
  SYSTEM_ROLES,
  type PermissionDefinition,
} from './catalog.generated.js';

const BY_CODE = new Map<string, PermissionDefinition>(PERMISSION_CATALOG.map((p) => [p.code, p]));

export function permissionDefinition(code: string): PermissionDefinition | undefined {
  return BY_CODE.get(code);
}

/**
 * The codes a set of selected codes grants: the selection plus everything it implies,
 * transitively (F02 §5.4 `implies`, expanded at resolution time).
 */
export function expandImplied(codes: Iterable<string>): Set<string> {
  const result = new Set<string>();
  const queue = [...codes];
  for (let code = queue.pop(); code !== undefined; code = queue.pop()) {
    if (result.has(code)) continue;
    result.add(code);
    queue.push(...(BY_CODE.get(code)?.implies ?? []));
  }
  return result;
}

export function systemRoleDefinition(key: string) {
  return SYSTEM_ROLES.find((role) => role.key === key);
}
