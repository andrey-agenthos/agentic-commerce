import { defineMessage } from '../i18n';

export const uiMessages = {
  close: defineMessage({ key: 'ui.close', source: 'Close' }),
  cancel: defineMessage({ key: 'ui.cancel', source: 'Cancel' }),
  confirm: defineMessage({ key: 'ui.confirm', source: 'Confirm' }),
  retry: defineMessage({ key: 'ui.retry', source: 'Retry' }),
  copy: defineMessage({ key: 'ui.copy', source: 'Copy' }),
  copied: defineMessage({ key: 'ui.copied', source: 'Copied' }),
  loading: defineMessage({ key: 'ui.loading', source: 'Loading…' }),
  errorTitle: defineMessage({ key: 'ui.error.title', source: "Couldn't load this" }),
  errorGeneric: defineMessage({ key: 'ui.error.generic', source: 'Something went wrong.' }),
  errorCode: defineMessage({ key: 'ui.error.code', source: 'Code: {code}' }),
  errorRequestId: defineMessage({ key: 'ui.error.request_id', source: 'Request ID: {id}' }),
  typedConfirmation: defineMessage({
    key: 'ui.confirm_dialog.typed',
    source: 'Type {phrase} to confirm.',
  }),
  typedConfirmationLabel: defineMessage({
    key: 'ui.confirm_dialog.typed_label',
    source: 'Confirmation',
  }),
  toggleSidebar: defineMessage({ key: 'ui.toggle_sidebar', source: 'Toggle sidebar' }),
  search: defineMessage({ key: 'ui.search', source: 'Search' }),
  noResults: defineMessage({ key: 'ui.no_results', source: 'No results.' }),
} as const;
