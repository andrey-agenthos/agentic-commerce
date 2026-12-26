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
  actionFailed: defineMessage({
    key: 'ui.action_failed',
    source: 'That did not work. Check the connection and try again.',
  }),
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
  breadcrumbs: defineMessage({ key: 'ui.breadcrumbs', source: 'Breadcrumbs' }),
  colorChoose: defineMessage({ key: 'ui.color.choose', source: 'Pick a colour: {label}' }),
  colorArea: defineMessage({ key: 'ui.color.area', source: 'Saturation and brightness' }),
  colorAreaValue: defineMessage({
    key: 'ui.color.area_value',
    source: 'Saturation {saturation}%, brightness {brightness}%',
  }),
  colorHue: defineMessage({ key: 'ui.color.hue', source: 'Hue' }),
  colorPresets: defineMessage({ key: 'ui.color.presets', source: 'Suggested colours' }),
  search: defineMessage({ key: 'ui.search', source: 'Search' }),
  noResults: defineMessage({ key: 'ui.no_results', source: 'No results.' }),
} as const;
