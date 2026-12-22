import { ApiRequestError } from '@commerce/api-client';
import { PROBLEM_TEXTS } from '@commerce/contracts';

export type Problem = { code: string; node_id?: string | null };

/** What went wrong with a save or publish: the publishing problems, or the server's own sentence. */
export function failureOf(error: unknown): { message: string | null; problems: Problem[] } {
  if (!(error instanceof ApiRequestError)) return { message: null, problems: [] };
  const first = error.body?.errors[0];
  const listed = (first?.details as { errors?: Problem[] } | undefined)?.errors;
  return { message: first?.message ?? null, problems: listed ?? [] };
}

export const problemText = (code: string) =>
  code in PROBLEM_TEXTS ? PROBLEM_TEXTS[code as keyof typeof PROBLEM_TEXTS] : null;
