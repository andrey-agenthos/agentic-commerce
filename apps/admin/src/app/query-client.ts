import { ApiRequestError } from '@commerce/api-client';
import { QueryClient } from '@tanstack/react-query';

/** A failure that can pass by itself: no answer, a server error or too many requests. */
export function isTransient(error: unknown): boolean {
  return !(error instanceof ApiRequestError) || error.status >= 500 || error.status === 429;
}

/** A refusal is shown at once; only a failure that can pass is tried again. */
export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: { queries: { retry: (count, error) => count < 2 && isTransient(error) } },
  });
}
