import { zodErrorToApiError, type Operation } from '@commerce/contracts';
import type { z } from 'zod';
import type { OperationContext, OperationHandlers } from './handlers.js';

/**
 * Validates what is passed on to another operation or schema. A refused value came from the caller,
 * so it is a 422 with its field, as if the caller had sent it there; a bare `parse` answers 500.
 */
export function parseInput<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw zodErrorToApiError(parsed.error, value);
  return parsed.data;
}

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
  const value = await handler(parseInput(operation.input, input), {
    ...context,
    operation: operation.name,
    response: { append: () => undefined },
  });
  return operation.output.parse(value) as z.output<O['output']>;
}
