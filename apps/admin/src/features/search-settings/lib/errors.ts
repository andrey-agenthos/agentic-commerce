import { ApiRequestError } from '@commerce/api-client';
import { ZodError } from 'zod';
import type { Translate } from '../../../shared/i18n';
import { searchMessages as m } from './messages';

/** The first error of a failed call, if the API answered one. */
export function firstError(error: unknown) {
  return error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
}

/** What a failed save says: a version conflict, the field and the API message, or a generic failure. */
export function errorText(t: Translate, error: unknown): string {
  if (error instanceof ZodError) {
    const issue = error.issues[0];
    return issue
      ? t(m.common.fieldError, { field: issue.path.join('.'), message: t(m.common.invalid) })
      : t(m.common.failed);
  }
  const first = firstError(error);
  if (first?.code === 'CONFLICT') return t(m.common.conflict);
  if (first?.field) return t(m.common.fieldError, { field: first.field, message: first.message });
  return first ? first.message : t(m.common.failed);
}
