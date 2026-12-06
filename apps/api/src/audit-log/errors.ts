import { ApiError } from '@commerce/contracts';
import { defineMessage } from '@commerce/messages';

// F02 §9.12 `TOO_MANY_ROWS`; the English text is the F26 message `errors.TOO_MANY_ROWS`.
export const AUDIT_LOG_ERRORS = {
  TOO_MANY_ROWS: {
    status: 422,
    message: defineMessage({
      key: 'errors.TOO_MANY_ROWS',
      source: 'The export would exceed 1,000,000 rows. Narrow the filters.',
      description:
        'Message of the error code TOO_MANY_ROWS, shown when an audit log export matches more than one million entries.',
      ui_element: 'message',
    }),
  },
} as const;

export function tooManyRows(rows: number): ApiError {
  const { status, message } = AUDIT_LOG_ERRORS.TOO_MANY_ROWS;
  return new ApiError(
    { code: 'TOO_MANY_ROWS', message: message.source, details: { rows } },
    { status },
  );
}
