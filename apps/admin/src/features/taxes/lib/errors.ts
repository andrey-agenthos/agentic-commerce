import { ApiRequestError } from '@commerce/api-client';

/** The API's own message of a refused request, else `fallback`. */
export function problemText(error: unknown, fallback: string): string {
  const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
  return first?.message ?? fallback;
}
