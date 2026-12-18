import type { Operation } from '@commerce/contracts';
import type { z } from 'zod';
import type { OperationContext, OperationHandlers } from './handlers.js';

/**
 * Runs another module's operation handler in-process with the caller's context (03 C-27) and
 * parses its output: a module uses an owner's operation instead of reading its tables.
 */
export async function invoke<O extends Operation>(
  handlers: OperationHandlers,
  operation: O,
  input: z.input<O['input']>,
  context: OperationContext,
): Promise<z.output<O['output']>> {
  const handler = handlers.get(operation.name);
  if (!handler) throw new Error(`${operation.name} has no handler`);
  const value = await handler(operation.input.parse(input), {
    ...context,
    operation: operation.name,
    response: { append: () => undefined },
  });
  return operation.output.parse(value) as z.output<O['output']>;
}
