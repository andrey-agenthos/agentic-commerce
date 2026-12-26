import { ApiError, type Operation } from '@commerce/contracts';
import type { z } from 'zod';
import type { OperationContext, OperationHandlers } from '../gateway/handlers.js';
import { parseInput } from '../gateway/invoke.js';

type Handler = (input: unknown, context: OperationContext) => Promise<unknown>;

/**
 * Runs another module's operation as the loyalty module (§9.5 service call): the caller's
 * context with the operation's own permissions and `grant` added, inside the same transaction.
 * An API error of the operation is turned into `fail({ code })`, so the caller answers with its own
 * error code.
 */
export async function serviceCall<O extends Operation>(
  handlers: OperationHandlers,
  operation: O,
  input: z.input<O['input']>,
  context: OperationContext,
  options: {
    grant?: readonly string[];
    /** `failure` is null when the operation is not registered. */
    fail: (failure: { code: string | undefined } | null) => Error;
  },
): Promise<z.output<O['output']>> {
  const handler = handlers.get(operation.name) as Handler | undefined;
  if (!handler) throw options.fail(null);
  const permissions = new Set([
    ...context.principal.permissions,
    ...operation.permissions,
    ...(options.grant ?? []),
  ]);
  const service = {
    ...context,
    operation: operation.name,
    principal: { ...context.principal, permissions },
  } as OperationContext;
  try {
    return (await handler(parseInput(operation.input, input), service)) as z.output<O['output']>;
  } catch (error) {
    if (error instanceof ApiError) throw options.fail({ code: error.items[0]?.code });
    throw error;
  }
}
