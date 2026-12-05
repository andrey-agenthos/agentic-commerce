import { defineMessage, type MessageDescriptor } from '@commerce/messages';
import type { StandardErrorCode } from './errors.js';

/**
 * The standard error messages of 9.3.2 as F26 messages (`errors.<CODE>`, namespace `errors`).
 * Each is the `message` of an error envelope item (BR-F26-24): rendered in the request language by
 * the gateway (F26.4), English here. A message never contains secrets.
 */
export const ERROR_MESSAGE_DESCRIPTORS = {
  UNAUTHENTICATED: defineMessage({
    key: 'errors.UNAUTHENTICATED',
    source: 'Authentication is required or the credential is not valid.',
    description:
      'Message of the standard API error code UNAUTHENTICATED, shown to developers and in the dashboard when a request fails.',
    ui_element: 'message',
  }),
  MFA_REQUIRED: defineMessage({
    key: 'errors.MFA_REQUIRED',
    source: 'This action needs a second authentication step.',
    description:
      'Message of the standard API error code MFA_REQUIRED, shown to developers and in the dashboard when a request fails.',
    ui_element: 'message',
  }),
  PERMISSION_DENIED: defineMessage({
    key: 'errors.PERMISSION_DENIED',
    source: 'You do not have permission to do this.',
    description:
      'Message of the standard API error code PERMISSION_DENIED, shown to developers and in the dashboard when a request fails.',
    ui_element: 'message',
  }),
  INSUFFICIENT_SCOPE: defineMessage({
    key: 'errors.INSUFFICIENT_SCOPE',
    source: 'The access token does not include the required scope.',
    description:
      'Message of the standard API error code INSUFFICIENT_SCOPE, shown to developers and in the dashboard when a request fails.',
    ui_element: 'message',
  }),
  IP_NOT_ALLOWED: defineMessage({
    key: 'errors.IP_NOT_ALLOWED',
    source: 'Requests from this IP address are not allowed for this credential.',
    description:
      'Message of the standard API error code IP_NOT_ALLOWED, shown to developers and in the dashboard when a request fails.',
    ui_element: 'message',
  }),
  ORIGIN_NOT_ALLOWED: defineMessage({
    key: 'errors.ORIGIN_NOT_ALLOWED',
    source: 'Requests from this origin are not allowed for this credential.',
    description:
      'Message of the standard API error code ORIGIN_NOT_ALLOWED, shown to developers and in the dashboard when a request fails.',
    ui_element: 'message',
  }),
  CHANNEL_NOT_ALLOWED: defineMessage({
    key: 'errors.CHANNEL_NOT_ALLOWED',
    source: 'This credential cannot access the requested channel.',
    description:
      'Message of the standard API error code CHANNEL_NOT_ALLOWED, shown to developers and in the dashboard when a request fails.',
    ui_element: 'message',
  }),
  APP_INACTIVE: defineMessage({
    key: 'errors.APP_INACTIVE',
    source: 'The app is not active.',
    description:
      'Message of the standard API error code APP_INACTIVE, shown to developers and in the dashboard when a request fails.',
    ui_element: 'message',
  }),
  ENVIRONMENT_UNAVAILABLE: defineMessage({
    key: 'errors.ENVIRONMENT_UNAVAILABLE',
    source: 'The environment is suspended or deleted.',
    description:
      'Message of the standard API error code ENVIRONMENT_UNAVAILABLE, shown to developers and in the dashboard when a request fails.',
    ui_element: 'message',
  }),
  MCP_DISABLED: defineMessage({
    key: 'errors.MCP_DISABLED',
    source: 'MCP is disabled for this environment.',
    description:
      'Message of the standard API error code MCP_DISABLED, shown to developers and in the dashboard when a request fails.',
    ui_element: 'message',
  }),
  NOT_FOUND: defineMessage({
    key: 'errors.NOT_FOUND',
    source: 'The resource does not exist.',
    description:
      'Message of the standard API error code NOT_FOUND, shown to developers and in the dashboard when a request fails.',
    ui_element: 'message',
  }),
  GONE: defineMessage({
    key: 'errors.GONE',
    source: 'The resource was removed permanently.',
    description:
      'Message of the standard API error code GONE, shown to developers and in the dashboard when a request fails.',
    ui_element: 'message',
  }),
  API_VERSION_SUNSET: defineMessage({
    key: 'errors.API_VERSION_SUNSET',
    source: 'The requested API version is retired.',
    description:
      'Message of the standard API error code API_VERSION_SUNSET, shown to developers and in the dashboard when a request fails.',
    ui_element: 'message',
  }),
  INVALID: defineMessage({
    key: 'errors.INVALID',
    source: 'The value is not valid.',
    description:
      'Message of the standard API error code INVALID, shown to developers and in the dashboard when a request fails.',
    ui_element: 'message',
  }),
  REQUIRED: defineMessage({
    key: 'errors.REQUIRED',
    source: 'A value is required.',
    description:
      'Message of the standard API error code REQUIRED, shown to developers and in the dashboard when a request fails.',
    ui_element: 'message',
  }),
  UNIQUE: defineMessage({
    key: 'errors.UNIQUE',
    source: 'The value is already in use.',
    description:
      'Message of the standard API error code UNIQUE, shown to developers and in the dashboard when a request fails.',
    ui_element: 'message',
  }),
  TOO_LONG: defineMessage({
    key: 'errors.TOO_LONG',
    source: 'The value is too long.',
    description:
      'Message of the standard API error code TOO_LONG, shown to developers and in the dashboard when a request fails.',
    ui_element: 'message',
  }),
  TOO_SHORT: defineMessage({
    key: 'errors.TOO_SHORT',
    source: 'The value is too short.',
    description:
      'Message of the standard API error code TOO_SHORT, shown to developers and in the dashboard when a request fails.',
    ui_element: 'message',
  }),
  OUT_OF_RANGE: defineMessage({
    key: 'errors.OUT_OF_RANGE',
    source: 'The value is outside the allowed range.',
    description:
      'Message of the standard API error code OUT_OF_RANGE, shown to developers and in the dashboard when a request fails.',
    ui_element: 'message',
  }),
  INVALID_FORMAT: defineMessage({
    key: 'errors.INVALID_FORMAT',
    source: 'The value does not have the expected format.',
    description:
      'Message of the standard API error code INVALID_FORMAT, shown to developers and in the dashboard when a request fails.',
    ui_element: 'message',
  }),
  INVALID_REFERENCE: defineMessage({
    key: 'errors.INVALID_REFERENCE',
    source: 'The referenced resource does not exist in this environment.',
    description:
      'Message of the standard API error code INVALID_REFERENCE, shown to developers and in the dashboard when a request fails.',
    ui_element: 'message',
  }),
  CONFLICT: defineMessage({
    key: 'errors.CONFLICT',
    source: 'The resource was changed by someone else. Read it again and retry.',
    description:
      'Message of the standard API error code CONFLICT, shown to developers and in the dashboard when a request fails.',
    ui_element: 'message',
  }),
  STATE_TRANSITION: defineMessage({
    key: 'errors.STATE_TRANSITION',
    source: 'The resource cannot move to that state from its current one.',
    description:
      'Message of the standard API error code STATE_TRANSITION, shown to developers and in the dashboard when a request fails.',
    ui_element: 'message',
  }),
  DEPENDENCY: defineMessage({
    key: 'errors.DEPENDENCY',
    source: 'The resource is still referenced by other resources.',
    description:
      'Message of the standard API error code DEPENDENCY, shown to developers and in the dashboard when a request fails.',
    ui_element: 'message',
  }),
  IDEMPOTENCY_KEY_REUSED: defineMessage({
    key: 'errors.IDEMPOTENCY_KEY_REUSED',
    source: 'The idempotency key was already used with a different request.',
    description:
      'Message of the standard API error code IDEMPOTENCY_KEY_REUSED, shown to developers and in the dashboard when a request fails.',
    ui_element: 'message',
  }),
  IDEMPOTENCY_IN_PROGRESS: defineMessage({
    key: 'errors.IDEMPOTENCY_IN_PROGRESS',
    source: 'A request with this idempotency key is still running.',
    description:
      'Message of the standard API error code IDEMPOTENCY_IN_PROGRESS, shown to developers and in the dashboard when a request fails.',
    ui_element: 'message',
  }),
  INVALID_CURSOR: defineMessage({
    key: 'errors.INVALID_CURSOR',
    source: 'The cursor is not valid for this request.',
    description:
      'Message of the standard API error code INVALID_CURSOR, shown to developers and in the dashboard when a request fails.',
    ui_element: 'message',
  }),
  UNSUPPORTED_API_VERSION: defineMessage({
    key: 'errors.UNSUPPORTED_API_VERSION',
    source: 'The requested API version is not supported.',
    description:
      'Message of the standard API error code UNSUPPORTED_API_VERSION, shown to developers and in the dashboard when a request fails.',
    ui_element: 'message',
  }),
  CHANNEL_REQUIRED: defineMessage({
    key: 'errors.CHANNEL_REQUIRED',
    source: 'A channel must be specified.',
    description:
      'Message of the standard API error code CHANNEL_REQUIRED, shown to developers and in the dashboard when a request fails.',
    ui_element: 'message',
  }),
  CHANNEL_INACTIVE: defineMessage({
    key: 'errors.CHANNEL_INACTIVE',
    source: 'The channel is not active.',
    description:
      'Message of the standard API error code CHANNEL_INACTIVE, shown to developers and in the dashboard when a request fails.',
    ui_element: 'message',
  }),
  LOCALE_NOT_SUPPORTED: defineMessage({
    key: 'errors.LOCALE_NOT_SUPPORTED',
    source: 'The requested locale is not supported.',
    description:
      'Message of the standard API error code LOCALE_NOT_SUPPORTED, shown to developers and in the dashboard when a request fails.',
    ui_element: 'message',
  }),
  ENVIRONMENT_REQUIRED: defineMessage({
    key: 'errors.ENVIRONMENT_REQUIRED',
    source: 'The X-Environment header is required for this request.',
    description:
      'Message of the standard API error code ENVIRONMENT_REQUIRED, shown to developers and in the dashboard when a request fails.',
    ui_element: 'message',
  }),
  QUERY_COST_EXCEEDED: defineMessage({
    key: 'errors.QUERY_COST_EXCEEDED',
    source: 'The request is too expensive to run.',
    description:
      'Message of the standard API error code QUERY_COST_EXCEEDED, shown to developers and in the dashboard when a request fails.',
    ui_element: 'message',
  }),
  QUERY_TOO_COMPLEX: defineMessage({
    key: 'errors.QUERY_TOO_COMPLEX',
    source: 'The request is too complex.',
    description:
      'Message of the standard API error code QUERY_TOO_COMPLEX, shown to developers and in the dashboard when a request fails.',
    ui_element: 'message',
  }),
  TOO_MANY_ITEMS: defineMessage({
    key: 'errors.TOO_MANY_ITEMS',
    source: 'The request contains too many items.',
    description:
      'Message of the standard API error code TOO_MANY_ITEMS, shown to developers and in the dashboard when a request fails.',
    ui_element: 'message',
  }),
  PAYLOAD_TOO_LARGE: defineMessage({
    key: 'errors.PAYLOAD_TOO_LARGE',
    source: 'The request body is too large.',
    description:
      'Message of the standard API error code PAYLOAD_TOO_LARGE, shown to developers and in the dashboard when a request fails.',
    ui_element: 'message',
  }),
  UNSUPPORTED_MEDIA_TYPE: defineMessage({
    key: 'errors.UNSUPPORTED_MEDIA_TYPE',
    source: 'The request content type is not supported.',
    description:
      'Message of the standard API error code UNSUPPORTED_MEDIA_TYPE, shown to developers and in the dashboard when a request fails.',
    ui_element: 'message',
  }),
  RATE_LIMITED: defineMessage({
    key: 'errors.RATE_LIMITED',
    source: 'Too many requests. Retry later.',
    description:
      'Message of the standard API error code RATE_LIMITED, shown to developers and in the dashboard when a request fails.',
    ui_element: 'message',
  }),
  PLAN_LIMIT_EXCEEDED: defineMessage({
    key: 'errors.PLAN_LIMIT_EXCEEDED',
    source: 'The plan limit was reached.',
    description:
      'Message of the standard API error code PLAN_LIMIT_EXCEEDED, shown to developers and in the dashboard when a request fails.',
    ui_element: 'message',
  }),
  QUOTA_EXCEEDED: defineMessage({
    key: 'errors.QUOTA_EXCEEDED',
    source: 'The monthly quota was used up.',
    description:
      'Message of the standard API error code QUOTA_EXCEEDED, shown to developers and in the dashboard when a request fails.',
    ui_element: 'message',
  }),
  CONFIRMATION_REQUIRED: defineMessage({
    key: 'errors.CONFIRMATION_REQUIRED',
    source: 'This operation needs confirmation.',
    description:
      'Message of the standard API error code CONFIRMATION_REQUIRED, shown to developers and in the dashboard when a request fails.',
    ui_element: 'message',
  }),
  CONFIRMATION_INVALID: defineMessage({
    key: 'errors.CONFIRMATION_INVALID',
    source: 'The confirmation is not valid or has expired.',
    description:
      'Message of the standard API error code CONFIRMATION_INVALID, shown to developers and in the dashboard when a request fails.',
    ui_element: 'message',
  }),
  CONFIRMATION_DECLINED: defineMessage({
    key: 'errors.CONFIRMATION_DECLINED',
    source: 'The confirmation was declined.',
    description:
      'Message of the standard API error code CONFIRMATION_DECLINED, shown to developers and in the dashboard when a request fails.',
    ui_element: 'message',
  }),
  DRY_RUN_NOT_SUPPORTED: defineMessage({
    key: 'errors.DRY_RUN_NOT_SUPPORTED',
    source: 'This operation cannot be simulated.',
    description:
      'Message of the standard API error code DRY_RUN_NOT_SUPPORTED, shown to developers and in the dashboard when a request fails.',
    ui_element: 'message',
  }),
  EXTENSION_FAILED: defineMessage({
    key: 'errors.EXTENSION_FAILED',
    source: 'An app extension failed.',
    description:
      'Message of the standard API error code EXTENSION_FAILED, shown to developers and in the dashboard when a request fails.',
    ui_element: 'message',
  }),
  EXTERNAL_SERVICE_ERROR: defineMessage({
    key: 'errors.EXTERNAL_SERVICE_ERROR',
    source: 'A connected service failed.',
    description:
      'Message of the standard API error code EXTERNAL_SERVICE_ERROR, shown to developers and in the dashboard when a request fails.',
    ui_element: 'message',
  }),
  TIMEOUT: defineMessage({
    key: 'errors.TIMEOUT',
    source: 'The operation took too long.',
    description:
      'Message of the standard API error code TIMEOUT, shown to developers and in the dashboard when a request fails.',
    ui_element: 'message',
  }),
  STOREFRONT_TRAFFIC_DISABLED: defineMessage({
    key: 'errors.STOREFRONT_TRAFFIC_DISABLED',
    source: 'Storefront traffic is switched off.',
    description:
      'Message of the standard API error code STOREFRONT_TRAFFIC_DISABLED, shown to developers and in the dashboard when a request fails.',
    ui_element: 'message',
  }),
  MAINTENANCE: defineMessage({
    key: 'errors.MAINTENANCE',
    source: 'The environment is in maintenance.',
    description:
      'Message of the standard API error code MAINTENANCE, shown to developers and in the dashboard when a request fails.',
    ui_element: 'message',
  }),
  SERVICE_UNAVAILABLE: defineMessage({
    key: 'errors.SERVICE_UNAVAILABLE',
    source: 'The service is temporarily unavailable.',
    description:
      'Message of the standard API error code SERVICE_UNAVAILABLE, shown to developers and in the dashboard when a request fails.',
    ui_element: 'message',
  }),
  INTERNAL: defineMessage({
    key: 'errors.INTERNAL',
    source: 'Something went wrong on our side.',
    description:
      'Message of the standard API error code INTERNAL, shown to developers and in the dashboard when a request fails.',
    ui_element: 'message',
  }),
} as const satisfies Record<StandardErrorCode, MessageDescriptor>;

/** English sources by code, for code that renders without a catalog (the fallback of F26 BR-F26-21). */
export const ERROR_MESSAGES: Readonly<Record<StandardErrorCode, string>> = Object.fromEntries(
  Object.entries(ERROR_MESSAGE_DESCRIPTORS).map(([code, descriptor]) => [code, descriptor.source]),
) as Record<StandardErrorCode, string>;
