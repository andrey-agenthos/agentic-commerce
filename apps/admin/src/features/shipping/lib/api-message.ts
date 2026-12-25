import { ApiRequestError } from '@commerce/api-client';

/** The API's own message of a refused request, else `fallback`. */
export function apiMessage(error: unknown, fallback: string): string {
  const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
  return first?.message ?? fallback;
}

export function apiCode(error: unknown): string | undefined {
  return error instanceof ApiRequestError ? error.body?.errors[0]?.code : undefined;
}
