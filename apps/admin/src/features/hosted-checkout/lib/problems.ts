import { ApiRequestError } from '@commerce/api-client';
import type { useT } from '../../../shared/i18n';
import { hostedCheckoutMessages as m } from './messages';

type T = ReturnType<typeof useT>;

/** The first API problem as text: contrast pairs, version conflicts, else the field message. */
export function problemText(error: unknown, t: T): string {
  if (!(error instanceof ApiRequestError)) return t(m.failed);
  const first = error.body?.errors[0];
  if (first?.code === 'CONTRAST_TOO_LOW') {
    const pairs =
      error.body?.errors.map((problem) => problem.field ?? problem.message).join(', ') ?? '';
    return t(m.contrastTooLow, { pairs });
  }
  if (first?.code === 'VERSION_CONFLICT') return t(m.conflict);
  return first?.field ? `${first.field}: ${first.message}` : (first?.message ?? t(m.failed));
}
