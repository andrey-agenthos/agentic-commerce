// F25 §8.1: `visible_if` is a permission expression: a code, `any(codes…)` or `all(codes…)`.
// One evaluator for the server (`dashboard.navigation`) and the dashboard's hide/disable rules.
import { z } from 'zod';

export type PermissionExpression =
  | string
  | { readonly any: readonly PermissionExpression[] }
  | { readonly all: readonly PermissionExpression[] };

export const PermissionExpressionSchema: z.ZodType<PermissionExpression, PermissionExpression> =
  z.lazy(() =>
    z.union([
      z.string(),
      z.object({ any: z.array(PermissionExpressionSchema) }),
      z.object({ all: z.array(PermissionExpressionSchema) }),
    ]),
  );

export const anyOf = (...parts: PermissionExpression[]): PermissionExpression => ({ any: parts });
export const allOf = (...parts: PermissionExpression[]): PermissionExpression => ({ all: parts });

/** True when `permissions` satisfy the expression. `null` means "any member" and always passes. */
export function evaluatePermissionExpression(
  expression: PermissionExpression | null,
  permissions: ReadonlySet<string> | readonly string[],
): boolean {
  if (expression === null) return true;
  const has = (code: string) =>
    Array.isArray(permissions)
      ? permissions.includes(code)
      : (permissions as ReadonlySet<string>).has(code);
  const walk = (node: PermissionExpression): boolean => {
    if (typeof node === 'string') return has(node);
    if ('any' in node) return node.any.some(walk);
    return node.all.every(walk);
  };
  return walk(expression);
}
