import { ApiRequestError } from '@commerce/api-client';

/** The first message of an API error, when there is one. */
export function problemOf(error: unknown): string | undefined {
  return error instanceof ApiRequestError ? error.body?.errors[0]?.message : undefined;
}
