import { ApiRequestError } from '@commerce/api-client';

/** The message of the first error of a failed operation call. */
export function problemMessage(error: unknown): string | undefined {
  return error instanceof ApiRequestError ? error.body?.errors[0]?.message : undefined;
}

/** True for the optimistic-locking conflict (BR-F04-41). */
export function isConflict(error: unknown): boolean {
  return error instanceof ApiRequestError && error.code === 'CONFLICT';
}
