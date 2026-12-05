import { evaluatePermissionExpression, type PermissionExpression } from '@commerce/contracts';
import { createContext, use, type ReactNode } from 'react';
import { decideAccess, type AccessDecision, type AccessRule } from './rules';

type Access = {
  can: (expression: PermissionExpression | null) => boolean;
  decide: (rule: AccessRule) => AccessDecision;
};

const AccessContext = createContext<ReadonlySet<string> | null>(null);

type AccessProviderProps = { permissions: readonly string[]; children: ReactNode };

/** Supplies the effective permissions of `dashboard.context` to every screen below the shell. */
export function AccessProvider({ permissions, children }: AccessProviderProps) {
  return <AccessContext value={new Set(permissions)}>{children}</AccessContext>;
}

export function useAccess(): Access {
  const permissions = use(AccessContext);
  if (!permissions) throw new Error('useAccess needs an AccessProvider');
  return {
    can: (expression) => evaluatePermissionExpression(expression, permissions),
    decide: (rule) => decideAccess(rule, permissions),
  };
}
