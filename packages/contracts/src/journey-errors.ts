// F19 §9.1 journey error codes as F26 messages (`errors.<CODE>`), plus the HTTP status of each.
import { defineMessage } from '@commerce/messages';
import { ApiError } from './errors.js';

export const JOURNEY_ERRORS = {
  JOURNEY_VALIDATION_FAILED: {
    status: 422,
    message: defineMessage({
      key: 'errors.JOURNEY_VALIDATION_FAILED',
      source: 'The automation has problems. Fix them and try again.',
      description:
        'Message of the automation error code JOURNEY_VALIDATION_FAILED, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  JOURNEY_NOT_EDITABLE: {
    status: 409,
    message: defineMessage({
      key: 'errors.JOURNEY_NOT_EDITABLE',
      source: 'This automation cannot be changed now.',
      description:
        'Message of the automation error code JOURNEY_NOT_EDITABLE, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  JOURNEY_NO_DRAFT: {
    status: 409,
    message: defineMessage({
      key: 'errors.JOURNEY_NO_DRAFT',
      source: 'There are no unpublished changes.',
      description:
        'Message of the automation error code JOURNEY_NO_DRAFT, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  ENROLLMENT_NOT_ACTIVE: {
    status: 409,
    message: defineMessage({
      key: 'errors.ENROLLMENT_NOT_ACTIVE',
      source: 'This customer is no longer in the automation.',
      description:
        'Message of the automation error code ENROLLMENT_NOT_ACTIVE, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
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
