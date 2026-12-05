import type { Operation } from '@commerce/contracts';
import { queryOptions } from '@tanstack/react-query';
import type { z } from 'zod';
import { callOperation, type ApiClientOptions } from './client.js';

/**
 * TanStack Query options for a read operation. The key is the operation name plus its input and
 * the environment, so a loader and a component hit the same cache entry (05 §4.1). The generator
 * of F04 replaces this with one typed factory per operation; the key shape stays.
 */
export function operationQueryOptions<O extends Operation>(
  client: ApiClientOptions,
  operation: O,
  input: z.input<O['input']>,
) {
  return queryOptions({
    queryKey: [
      operation.name,
      client.organization ?? null,
      client.environmentId ?? null,
      input,
    ] as const,
    queryFn: ({ signal }): Promise<z.output<O['output']>> =>
      callOperation(client, operation, input, { signal }),
  });
}
