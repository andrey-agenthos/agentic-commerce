// F19 §9.6 one-time email error codes as F26 messages (`errors.<CODE>`), plus the HTTP status.
import { defineMessage } from '@commerce/messages';
import { ApiError } from './errors.js';

export const BROADCAST_ERRORS = {
  BROADCAST_STATE: {
    status: 409,
    message: defineMessage({
      key: 'errors.BROADCAST_STATE',
      source: 'This email cannot be changed like that now.',
      description:
        'Message of the one-time email error code BROADCAST_STATE, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  BROADCAST_SCHEDULE_TOO_SOON: {
    status: 422,
    message: defineMessage({
      key: 'errors.BROADCAST_SCHEDULE_TOO_SOON',
      source: 'Choose a time at least 5 minutes from now.',
      description:
        'Message of the one-time email error code BROADCAST_SCHEDULE_TOO_SOON, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  BROADCAST_AUDIENCE_EMPTY: {
    status: 422,
    message: defineMessage({
      key: 'errors.BROADCAST_AUDIENCE_EMPTY',
      source: 'Nobody would receive this email.',
      description:
        'Message of the one-time email error code BROADCAST_AUDIENCE_EMPTY, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  BROADCAST_INCOMPLETE: {
    status: 422,
    message: defineMessage({
      key: 'errors.BROADCAST_INCOMPLETE',
      source: 'Choose the audience, the email and the time first.',
      description:
        'Message of the one-time email error code BROADCAST_INCOMPLETE, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  BROADCAST_EMAIL_UNSUITABLE: {
    status: 422,
    message: defineMessage({
      key: 'errors.BROADCAST_EMAIL_UNSUITABLE',
      source:
        'This email cannot be sent once to an audience: finish it, and leave out cart items and discount codes.',
      description:
        'Message of the one-time email error code BROADCAST_EMAIL_UNSUITABLE, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  SENDER_NOT_VERIFIED: {
    status: 422,
    message: defineMessage({
      key: 'errors.SENDER_NOT_VERIFIED',
      source: 'Set up email sending and confirm your sending address first.',
      description:
        'Message of the one-time email error code SENDER_NOT_VERIFIED, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
} as const;
export type BroadcastErrorCode = keyof typeof BROADCAST_ERRORS;

export function broadcastError(
  code: BroadcastErrorCode,
  field?: string,
  details?: Record<string, unknown>,
): ApiError {
  const entry = BROADCAST_ERRORS[code];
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
