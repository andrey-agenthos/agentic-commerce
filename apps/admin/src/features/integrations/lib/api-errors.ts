import { ApiRequestError } from '@commerce/api-client';
import type { UseFormReturn } from 'react-hook-form';
import type { ConnectionFormValues } from './form-values';

/**
 * Puts the field errors of the API error envelope on the inputs they name (`credentials.<field>`,
 * `settings.<field>`, `name`) and returns the message to show for the rest, or null when every
 * error found its input.
 */
export function applyApiErrors(
  error: unknown,
  form: UseFormReturn<ConnectionFormValues>,
  scope: 'credentials' | 'settings',
  fieldNames: ReadonlySet<string>,
): string | null {
  if (!(error instanceof ApiRequestError)) return '';
  const items = error.body?.errors ?? [];
  let rest: string | null = null;
  for (const item of items) {
    const field = item.field ?? '';
    const name = field.startsWith(`${scope}.`) ? field.slice(scope.length + 1) : null;
    if (name !== null && fieldNames.has(name)) {
      form.setError(`fields.${name}`, { message: item.message });
    } else if (field === 'name') {
      form.setError('name', { message: item.message });
    } else {
      rest ??= item.message;
    }
  }
  return items.length === 0 ? error.message : rest;
}
