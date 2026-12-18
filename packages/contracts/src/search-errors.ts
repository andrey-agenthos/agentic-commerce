import { defineMessage, type MessageDescriptor } from '@commerce/messages';
import { ApiError } from './errors.js';

// F22 §9.2 search error codes as F26 messages (`errors.<CODE>`), plus the HTTP status of each code.

export const SEARCH_ERRORS = {
  SEARCH_SETTINGS_LIMIT: {
    status: 422,
    message: defineMessage({
      key: 'errors.SEARCH_SETTINGS_LIMIT',
      source: 'This goes over a search settings limit of the plan or the platform.',
      description:
        'Message of the search error code SEARCH_SETTINGS_LIMIT (too many searchable fields, facets, synonyms or merchandising rules), shown to developers and in the dashboard.',
      ui_element: 'message',
    }),
  },
  MERCH_RULE_INVALID_TARGET: {
    status: 422,
    message: defineMessage({
      key: 'errors.MERCH_RULE_INVALID_TARGET',
      source: 'The rule points at a product, category, collection or brand that cannot be used.',
      description:
        'Message of the search error code MERCH_RULE_INVALID_TARGET: a merchandising rule references a missing or unpublished target. Shown to developers and in the dashboard.',
      ui_element: 'message',
    }),
  },
  SEARCH_REINDEX_IN_PROGRESS: {
    status: 409,
    message: defineMessage({
      key: 'errors.SEARCH_REINDEX_IN_PROGRESS',
      source: 'A rebuild of this search index is almost finished; try again when it is done.',
      description:
        'Message of the search error code SEARCH_REINDEX_IN_PROGRESS: a manual rebuild was asked while one is more than 80 % done. Shown to developers and in the dashboard.',
      ui_element: 'message',
    }),
  },
  SEARCH_ROLLBACK_UNAVAILABLE: {
    status: 409,
    message: defineMessage({
      key: 'errors.SEARCH_ROLLBACK_UNAVAILABLE',
      source: 'There is no previous version of this search index to go back to.',
      description:
        'Message of the search error code SEARCH_ROLLBACK_UNAVAILABLE: no retired index version within the 24-hour rollback window. Shown to developers and in the dashboard.',
      ui_element: 'message',
    }),
  },
  SEARCH_INVALID_FILTER: {
    status: 422,
    message: defineMessage({
      key: 'errors.SEARCH_INVALID_FILTER',
      source: 'This filter cannot be used here.',
      description:
        'Message of the search error code SEARCH_INVALID_FILTER: an unknown facet key, a value of the wrong type or a minimum above the maximum (`field` names the filter). Shown to developers and shoppers.',
      ui_element: 'message',
    }),
  },
  SEARCH_INVALID_SORT: {
    status: 422,
    message: defineMessage({
      key: 'errors.SEARCH_INVALID_SORT',
      source: 'This sort order is not available.',
      description:
        "Message of the search error code SEARCH_INVALID_SORT: the sort key is not enabled in the channel's search settings. Shown to developers and shoppers.",
      ui_element: 'message',
    }),
  },
  SEARCH_RESULT_WINDOW_EXCEEDED: {
    status: 422,
    message: defineMessage({
      key: 'errors.SEARCH_RESULT_WINDOW_EXCEEDED',
      source: 'Results this far down cannot be shown; refine the search.',
      description:
        'Message of the search error code SEARCH_RESULT_WINDOW_EXCEEDED: page × per_page goes past the result window of the channel (BR-F22-014). Shown to developers and shoppers.',
      ui_element: 'message',
    }),
  },
  SEARCH_UNAVAILABLE: {
    status: 503,
    message: defineMessage({
      key: 'errors.SEARCH_UNAVAILABLE',
      source: 'Search is unavailable for a moment. Please try again.',
      description:
        'Message of the search error code SEARCH_UNAVAILABLE: the search engine is down or the channel has no live index yet; retryable after Retry-After. Shown to shoppers.',
      ui_element: 'message',
    }),
  },
} as const satisfies Record<string, { status: number; message: MessageDescriptor }>;

export type SearchErrorCode = keyof typeof SEARCH_ERRORS;

/** A domain error of F22 §9.2: its own status and message key. */
export function searchError(
  code: SearchErrorCode,
  field?: string,
  details?: Record<string, unknown>,
): ApiError {
  const entry = SEARCH_ERRORS[code];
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
