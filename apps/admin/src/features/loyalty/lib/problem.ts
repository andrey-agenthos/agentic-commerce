import { ApiRequestError } from '@commerce/api-client';

export type Problem = {
  code: string | undefined;
  message: string | undefined;
  details: Record<string, unknown>;
};

/** The first error of a failed operation call. */
export function problemOf(error: unknown): Problem {
  const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
  return {
    code: first?.code,
    message: first?.message,
    details: first?.details ?? {},
  };
}
