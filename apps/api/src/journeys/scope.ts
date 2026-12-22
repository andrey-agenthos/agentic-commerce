import { currentScope, runInScope } from '@commerce/db';

export type EnvironmentRef = { organizationId: string; environmentId: string };

/** `fn` in the environment's scope: the open one, else a new transaction. */
export function inEnvironmentScope<T>(ref: EnvironmentRef, fn: () => Promise<T>): Promise<T> {
  if (currentScope()) return fn();
  return runInScope(
    {
      kind: 'environment',
      organizationId: ref.organizationId,
      environmentId: ref.environmentId,
    },
    fn,
  );
}
