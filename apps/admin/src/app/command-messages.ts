import { defineMessage } from '../shared/i18n';

export const commandMessages = {
  placeholder: defineMessage({
    key: 'shell.palette.placeholder',
    source: 'Search or type a command…',
  }),
  recent: defineMessage({ key: 'shell.palette.recent', source: 'Recent' }),
  suggested: defineMessage({ key: 'shell.palette.suggested', source: 'Suggested' }),
  pages: defineMessage({ key: 'shell.palette.pages', source: 'Pages' }),
  actions: defineMessage({ key: 'shell.palette.actions', source: 'Actions' }),
  modeHint: defineMessage({
    key: 'shell.palette.mode_hint',
    source: '{actions} actions · {pages} go to a page',
    description: 'The two prefixes of the palette: > and /',
  }),
  noResults: defineMessage({
    key: 'shell.palette.no_results',
    source: 'No results for “{query}”',
  }),
  searchIn: defineMessage({ key: 'shell.palette.search_in', source: 'Search in {place}' }),
  footerKeys: defineMessage({
    key: 'shell.palette.footer_keys',
    source: '{open} open · {newTab} open in a new tab · {cycle} next group',
  }),
  keyOpen: defineMessage({ key: 'shell.palette.key_open', source: 'Enter' }),
  keyCycle: defineMessage({ key: 'shell.palette.key_cycle', source: 'Tab' }),
  actionCreateChannel: defineMessage({
    key: 'shell.palette.action.create_channel',
    source: 'Create channel',
  }),
  actionNotificationSettings: defineMessage({
    key: 'shell.palette.action.notification_settings',
    source: 'Notification preferences',
  }),
  actionOrganization: defineMessage({
    key: 'shell.palette.action.organization',
    source: 'Open the organization dashboard',
  }),
  actionThemeDark: defineMessage({
    key: 'shell.palette.action.theme_dark',
    source: 'Switch to the dark theme',
  }),
  actionThemeLight: defineMessage({
    key: 'shell.palette.action.theme_light',
    source: 'Switch to the light theme',
  }),
  actionAllChannels: defineMessage({
    key: 'shell.palette.action.all_channels',
    source: 'Show all channels',
  }),
  actionFilterChannel: defineMessage({
    key: 'shell.palette.action.filter_channel',
    source: 'Filter to channel {name}',
  }),
} as const;
