import { defineMessage, type MessageDescriptor } from '@commerce/messages';
import { ATTRIBUTE_ERRORS } from './attribute-errors.js';
import { ApiError } from './errors.js';

// F19 §9.1 domain error codes as F26 messages (`errors.<CODE>`), plus the HTTP status of each code.
// `ATTRIBUTE_TYPE_MISMATCH` is shared with F06 (a different meaning there), so F19 renders it with
// the F06 text of `ATTRIBUTE_VALUE_INVALID` ("The value is not valid for this attribute.").

export const AUTOMATION_ERRORS = {
  ATTRIBUTE_TYPE_MISMATCH: {
    status: 422,
    message: ATTRIBUTE_ERRORS.ATTRIBUTE_VALUE_INVALID.message,
  },
  ATTRIBUTE_NOT_WRITABLE: {
    status: 422,
    message: defineMessage({
      key: 'errors.ATTRIBUTE_NOT_WRITABLE',
      source: 'This profile attribute cannot be changed from here.',
      description:
        'Message of the campaigns and messaging error code ATTRIBUTE_NOT_WRITABLE, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  ATTRIBUTE_LIMIT: {
    status: 422,
    message: defineMessage({
      key: 'errors.ATTRIBUTE_LIMIT',
      source: 'An environment can have at most 200 profile attributes. Archive one first.',
      description:
        'Message of the campaigns and messaging error code ATTRIBUTE_LIMIT, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  TRACK_SCHEMA_MISMATCH: {
    status: 422,
    message: defineMessage({
      key: 'errors.TRACK_SCHEMA_MISMATCH',
      source: 'The event properties do not match the registered event schema.',
      description:
        'Message of the campaigns and messaging error code TRACK_SCHEMA_MISMATCH, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  TRACK_EVENT_LIMIT: {
    status: 422,
    message: defineMessage({
      key: 'errors.TRACK_EVENT_LIMIT',
      source: 'The environment has reached its limit of event definitions.',
      description:
        'Message of the campaigns and messaging error code TRACK_EVENT_LIMIT, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  TRACK_RESERVED_NAME: {
    status: 422,
    message: defineMessage({
      key: 'errors.TRACK_RESERVED_NAME',
      source: 'Event names with a dot are reserved for platform events.',
      description:
        'Message of the campaigns and messaging error code TRACK_RESERVED_NAME, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  CHANNEL_NOT_CONFIGURED: {
    status: 422,
    message: defineMessage({
      key: 'errors.CHANNEL_NOT_CONFIGURED',
      source: 'No active delivery provider is set up for this channel.',
      description:
        'Message of the campaigns and messaging error code CHANNEL_NOT_CONFIGURED, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  SENDER_NOT_VERIFIED: {
    status: 422,
    message: defineMessage({
      key: 'errors.SENDER_NOT_VERIFIED',
      source: 'The sender identity is not verified yet.',
      description:
        'Message of the campaigns and messaging error code SENDER_NOT_VERIFIED, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  DOMAIN_VERIFICATION_FAILED: {
    status: 422,
    message: defineMessage({
      key: 'errors.DOMAIN_VERIFICATION_FAILED',
      source: 'The DNS records of the sender domain could not be verified.',
      description:
        'Message of the campaigns and messaging error code DOMAIN_VERIFICATION_FAILED, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  PROVIDER_ERROR: {
    status: 502,
    message: defineMessage({
      key: 'errors.PROVIDER_ERROR',
      source: 'The delivery provider answered with an error.',
      description:
        'Message of the campaigns and messaging error code PROVIDER_ERROR, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  CONSENT_ADDRESS_MISSING: {
    status: 422,
    message: defineMessage({
      key: 'errors.CONSENT_ADDRESS_MISSING',
      source: 'The customer has no email address or phone number for this channel.',
      description:
        'Message of the campaigns and messaging error code CONSENT_ADDRESS_MISSING, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  PREFERENCE_TOKEN_INVALID: {
    status: 401,
    message: defineMessage({
      key: 'errors.PREFERENCE_TOKEN_INVALID',
      source: 'This preferences link is not valid or has expired.',
      description:
        'Message of the campaigns and messaging error code PREFERENCE_TOKEN_INVALID, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  UNSUBSCRIBE_TOKEN_INVALID: {
    status: 401,
    message: defineMessage({
      key: 'errors.UNSUBSCRIBE_TOKEN_INVALID',
      source: 'This unsubscribe link is not valid.',
      description:
        'Message of the campaigns and messaging error code UNSUBSCRIBE_TOKEN_INVALID, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  CONSENT_TOKEN_INVALID: {
    status: 401,
    message: defineMessage({
      key: 'errors.CONSENT_TOKEN_INVALID',
      source: 'This confirmation link is not valid or has expired.',
      description:
        'Message of the campaigns and messaging error code CONSENT_TOKEN_INVALID, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  TEMPLATE_LIQUID_SYNTAX: {
    status: 422,
    message: defineMessage({
      key: 'errors.TEMPLATE_LIQUID_SYNTAX',
      source: 'The template has a Liquid syntax error.',
      description:
        'Message of the campaigns and messaging error code TEMPLATE_LIQUID_SYNTAX, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  TEMPLATE_RENDER_ERROR: {
    status: 422,
    message: defineMessage({
      key: 'errors.TEMPLATE_RENDER_ERROR',
      source: 'The template could not be rendered with this data.',
      description:
        'Message of the campaigns and messaging error code TEMPLATE_RENDER_ERROR, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  TEMPLATE_MISSING_UNSUBSCRIBE: {
    status: 422,
    message: defineMessage({
      key: 'errors.TEMPLATE_MISSING_UNSUBSCRIBE',
      source: 'A marketing email needs an unsubscribe link and the store postal address.',
      description:
        'Message of the campaigns and messaging error code TEMPLATE_MISSING_UNSUBSCRIBE, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  TEMPLATE_IN_USE: {
    status: 409,
    message: defineMessage({
      key: 'errors.TEMPLATE_IN_USE',
      source: 'The template is used by a journey, broadcast or notification.',
      description:
        'Message of the campaigns and messaging error code TEMPLATE_IN_USE, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  TEMPLATE_SYSTEM_PROTECTED: {
    status: 409,
    message: defineMessage({
      key: 'errors.TEMPLATE_SYSTEM_PROTECTED',
      source: 'A default template cannot be deleted. Reset it to the default instead.',
      description:
        'Message of the campaigns and messaging error code TEMPLATE_SYSTEM_PROTECTED, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  TEMPLATE_TOO_LARGE: {
    status: 422,
    message: defineMessage({
      key: 'errors.TEMPLATE_TOO_LARGE',
      source: 'The template content is larger than 2 MB.',
      description:
        'Message of the campaigns and messaging error code TEMPLATE_TOO_LARGE, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  TEST_RECIPIENT_NOT_ALLOWED: {
    status: 422,
    message: defineMessage({
      key: 'errors.TEST_RECIPIENT_NOT_ALLOWED',
      source:
        'Test messages can only go to staff members, allow-listed addresses or verified test numbers.',
      description:
        'Message of the campaigns and messaging error code TEST_RECIPIENT_NOT_ALLOWED, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  RECIPIENT_NOT_REACHABLE: {
    status: 422,
    message: defineMessage({
      key: 'errors.RECIPIENT_NOT_REACHABLE',
      source: 'The recipient has no address on this channel.',
      description:
        'Message of the campaigns and messaging error code RECIPIENT_NOT_REACHABLE, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
} as const satisfies Record<string, { status: number; message: MessageDescriptor }>;

export type AutomationErrorCode = keyof typeof AUTOMATION_ERRORS;

/** An F19 domain error with its HTTP status and F26 message. */
export function automationError(
  code: AutomationErrorCode,
  field?: string,
  details?: Record<string, unknown>,
): ApiError {
  const entry = AUTOMATION_ERRORS[code];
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
