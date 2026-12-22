import { ApiRequestError } from '@commerce/api-client';
import { PROBLEM_TEXTS } from '@commerce/contracts';

export type Problem = { code: string; node_id?: string | null };

/** What went wrong with a save or publish: the publishing problems, or the server's own sentence. */
export function failureOf(error: unknown): {
  message: string | null;
  problems: Problem[];
  /** What a ready-made automation could not find in the store. */
  missing: string[];
} {
  if (!(error instanceof ApiRequestError)) return { message: null, problems: [], missing: [] };
  const first = error.body?.errors[0];
  const details = first?.details as { errors?: Problem[]; missing?: string[] } | undefined;
  return {
    message: first?.message ?? null,
    problems: details?.errors ?? [],
    missing: details?.missing ?? [],
  };
}

export const problemText = (code: string) =>
  code in PROBLEM_TEXTS ? PROBLEM_TEXTS[code as keyof typeof PROBLEM_TEXTS] : null;
