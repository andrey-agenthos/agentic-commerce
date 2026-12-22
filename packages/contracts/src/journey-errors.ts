// F19 §9.1 journey error codes as F26 messages (`errors.<CODE>`), plus the HTTP status of each.
import { defineMessage } from '@commerce/messages';
import { ApiError } from './errors.js';

const message = (code: string, source: string) =>
  defineMessage({
    key: `errors.${code}`,
    source,
    description: `Message of the automation error code ${code}, shown to developers and in the dashboard when a request fails.`,
    ui_element: 'message',
  });

export const JOURNEY_ERRORS = {
  JOURNEY_VALIDATION_FAILED: {
    status: 422,
    message: message(
      'JOURNEY_VALIDATION_FAILED',
      'The automation has problems. Fix them and try again.',
    ),
  },
  JOURNEY_NOT_EDITABLE: {
    status: 409,
    message: message('JOURNEY_NOT_EDITABLE', 'This automation cannot be changed now.'),
  },
  JOURNEY_NO_DRAFT: {
    status: 409,
    message: message('JOURNEY_NO_DRAFT', 'There are no unpublished changes.'),
  },
  ENROLLMENT_NOT_ACTIVE: {
    status: 409,
    message: message('ENROLLMENT_NOT_ACTIVE', 'This customer is no longer in the automation.'),
  },
} as const;
export type JourneyErrorCode = keyof typeof JOURNEY_ERRORS;

export function journeyError(
  code: JourneyErrorCode,
  field?: string,
  details?: Record<string, unknown>,
): ApiError {
  const entry = JOURNEY_ERRORS[code];
  return new ApiError(
    {
      code,
      message: entry.message.source,
      messageKey: entry.message.key,
      ...(field === undefined ? {} : { field }),
      ...(details === undefined ? {} : { details }),
    },
    { status: entry.status },
  );
}
