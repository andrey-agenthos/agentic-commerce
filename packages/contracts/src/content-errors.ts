import { defineMessage, type MessageDescriptor } from '@commerce/messages';
import { ApiError } from './errors.js';

// F21 §9 domain error codes as F26 messages (`errors.<CODE>`), plus the HTTP status of each code.

export const CONTENT_ERRORS = {
  SLUG_RESERVED: {
    status: 422,
    message: defineMessage({
      key: 'errors.SLUG_RESERVED',
      source: 'This slug is reserved by another URL of the storefront; choose another one.',
      description:
        'Message of the content and SEO error code SLUG_RESERVED, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  URL_PREFIX_CONFLICT: {
    status: 409,
    message: defineMessage({
      key: 'errors.URL_PREFIX_CONFLICT',
      source: 'Another routable page type already uses this URL prefix.',
      description:
        'Message of the content and SEO error code URL_PREFIX_CONFLICT, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  PAGE_CYCLE: {
    status: 422,
    message: defineMessage({
      key: 'errors.PAGE_CYCLE',
      source: 'A page cannot be moved under itself or one of its own child pages.',
      description:
        'Message of the content and SEO error code PAGE_CYCLE, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  PAGE_TYPE_MISMATCH: {
    status: 422,
    message: defineMessage({
      key: 'errors.PAGE_TYPE_MISMATCH',
      source: 'The parent page must be of the same page type.',
      description:
        'Message of the content and SEO error code PAGE_TYPE_MISMATCH, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  PAGE_DEPTH_EXCEEDED: {
    status: 422,
    message: defineMessage({
      key: 'errors.PAGE_DEPTH_EXCEEDED',
      source: 'Pages can be nested at most 5 levels deep.',
      description:
        'Message of the content and SEO error code PAGE_DEPTH_EXCEEDED, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  MENU_DEPTH_EXCEEDED: {
    status: 422,
    message: defineMessage({
      key: 'errors.MENU_DEPTH_EXCEEDED',
      source: 'The menu item is nested deeper than the menu allows.',
      description:
        'Message of the content and SEO error code MENU_DEPTH_EXCEEDED, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  URL_SCHEME_FORBIDDEN: {
    status: 422,
    message: defineMessage({
      key: 'errors.URL_SCHEME_FORBIDDEN',
      source: 'Menu links take http(s), mailto: or tel: addresses or a path starting with /.',
      description:
        'Message of the content and SEO error code URL_SCHEME_FORBIDDEN, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  REDIRECT_LOOP: {
    status: 422,
    message: defineMessage({
      key: 'errors.REDIRECT_LOOP',
      source: 'The redirect would lead back to its own source.',
      description:
        'Message of the content and SEO error code REDIRECT_LOOP, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  SOURCE_RESERVED: {
    status: 422,
    message: defineMessage({
      key: 'errors.SOURCE_RESERVED',
      source: 'This path is reserved by the storefront and cannot be redirected.',
      description:
        'Message of the content and SEO error code SOURCE_RESERVED, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  PATTERN_INVALID: {
    status: 422,
    message: defineMessage({
      key: 'errors.PATTERN_INVALID',
      source: 'The redirect pattern is not valid: use literal segments, :name and at most three *.',
      description:
        'Message of the content and SEO error code PATTERN_INVALID, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  URL_PATTERN_AMBIGUOUS: {
    status: 422,
    message: defineMessage({
      key: 'errors.URL_PATTERN_AMBIGUOUS',
      source:
        'Two URL patterns start with the same fixed part, so their URLs cannot be told apart; give each its own prefix.',
      description:
        'Message of the content and SEO error code URL_PATTERN_AMBIGUOUS, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  TEMPLATE_VARIABLE_UNKNOWN: {
    status: 422,
    message: defineMessage({
      key: 'errors.TEMPLATE_VARIABLE_UNKNOWN',
      source: 'The template uses a variable that is not available for this type.',
      description:
        'Message of the content and SEO error code TEMPLATE_VARIABLE_UNKNOWN, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
} as const satisfies Record<string, { status: number; message: MessageDescriptor }>;

export type ContentErrorCode = keyof typeof CONTENT_ERRORS;

/** A domain error of F21 §9: its own status and message key. */
export function contentError(
  code: ContentErrorCode,
  field?: string,
  details?: Record<string, unknown>,
): ApiError {
  const entry = CONTENT_ERRORS[code];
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
