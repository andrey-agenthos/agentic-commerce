import { ApiRequestError } from '@commerce/api-client';
import { useState } from 'react';
import { useT } from '../../../shared/i18n';
import { broadcastMessages as m } from '../lib/messages';

/** What the server said when an action failed. */
export function useProblem() {
  const t = useT();
  const [problem, setProblem] = useState<string | null>(null);
  return {
    problem,
    clear: () => {
      setProblem(null);
    },
    report: (error: unknown) => {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      setProblem(first?.message ?? t(m.failed));
    },
  };
}
