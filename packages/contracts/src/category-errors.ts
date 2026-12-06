import { defineMessage, type MessageDescriptor } from '@commerce/messages';
import { ApiError } from './errors.js';

// F08 §9.1 domain error codes as F26 messages (`errors.<CODE>`), plus the HTTP status of each code.

export const CATEGORY_ERRORS = {
  CATEGORY_MAX_DEPTH: {
    status: 422,
    message: defineMessage({
      key: 'errors.CATEGORY_MAX_DEPTH',
      source: 'A category tree can have at most 10 levels.',
      description:
        'Message of the categories and collections error code CATEGORY_MAX_DEPTH, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  CATEGORY_CYCLE: {
    status: 422,
    message: defineMessage({
      key: 'errors.CATEGORY_CYCLE',
      source: 'A category cannot be moved under itself or one of its own subcategories.',
      description:
        'Message of the categories and collections error code CATEGORY_CYCLE, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  PRODUCT_NOT_IN_CATEGORY: {
    status: 422,
    message: defineMessage({
      key: 'errors.PRODUCT_NOT_IN_CATEGORY',
      source: 'The product is not in this category, so it cannot be pinned there.',
      description:
        'Message of the categories and collections error code PRODUCT_NOT_IN_CATEGORY, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  TOO_MANY_CATEGORIES: {
    status: 422,
    message: defineMessage({
      key: 'errors.TOO_MANY_CATEGORIES',
      source: 'A product can have at most 20 additional categories.',
      description:
        'Message of the categories and collections error code TOO_MANY_CATEGORIES, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  TOO_MANY_PINS: {
    status: 422,
    message: defineMessage({
      key: 'errors.TOO_MANY_PINS',
      source: 'A listing can have at most 500 pinned products.',
      description:
        'Message of the categories and collections error code TOO_MANY_PINS, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  TOO_MANY_TAGS: {
    status: 422,
    message: defineMessage({
      key: 'errors.TOO_MANY_TAGS',
      source: 'A product can have at most 50 tags.',
      description:
        'Message of the categories and collections error code TOO_MANY_TAGS, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  BRAND_MERGE_INVALID: {
    status: 422,
    message: defineMessage({
      key: 'errors.BRAND_MERGE_INVALID',
      source: 'A brand merge needs at least one source brand, and the target cannot be a source.',
      description:
        'Message of the categories and collections error code BRAND_MERGE_INVALID, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  INVALID_RULE: {
    status: 422,
    message: defineMessage({
      key: 'errors.INVALID_RULE',
      source: 'The rule combines a field, operator and value that do not fit together.',
      description:
        'Message of the categories and collections error code INVALID_RULE, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  COLLECTION_KIND_MISMATCH: {
    status: 422,
    message: defineMessage({
      key: 'errors.COLLECTION_KIND_MISMATCH',
      source: 'This operation does not apply to a collection of this kind.',
      description:
        'Message of the categories and collections error code COLLECTION_KIND_MISMATCH, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  MATERIALIZATION_IN_PROGRESS: {
    status: 409,
    message: defineMessage({
      key: 'errors.MATERIALIZATION_IN_PROGRESS',
      source: 'The collection is being recalculated; try again in a moment.',
      description:
        'Message of the categories and collections error code MATERIALIZATION_IN_PROGRESS, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
} as const satisfies Record<string, { status: number; message: MessageDescriptor }>;

export type CategoryErrorCode = keyof typeof CATEGORY_ERRORS;

/** A domain error of F08 §9.1: its own status and message key. */
export function categoryError(
  code: CategoryErrorCode,
  field?: string,
  details?: Record<string, unknown>,
): ApiError {
  const entry = CATEGORY_ERRORS[code];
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
