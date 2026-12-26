import { defineMessage } from '../shared/i18n';

export const shellMessages = {
  recentGroup: defineMessage({ key: 'shell.palette_recent', source: 'Recent' }),
  appName: defineMessage({ key: 'shell.app_name', source: 'Commerce' }),
  skipToContent: defineMessage({ key: 'shell.skip_to_content', source: 'Skip to content' }),
  loading: defineMessage({ key: 'shell.loading', source: 'Loading…' }),
  home: defineMessage({ key: 'shell.home', source: 'Home' }),
  orders: defineMessage({ key: 'shell.orders', source: 'Orders' }),
  taxes: defineMessage({ key: 'shell.taxes', source: 'Taxes' }),
  organization: defineMessage({ key: 'shell.organization', source: 'Organization' }),
  organizationStores: defineMessage({ key: 'shell.organization_stores', source: 'Stores' }),
  storeSwitcherLabel: defineMessage({
    key: 'shell.store_switcher',
    source: 'Switch store or environment',
  }),
  environmentUnavailable: defineMessage({
    key: 'shell.environment_unavailable',
    source: 'Unavailable: {status}',
    description: 'Why an environment cannot be opened, e.g. suspended',
  }),
  header: defineMessage({ key: 'shell.header', source: 'Header' }),
  sidebar: defineMessage({ key: 'shell.sidebar', source: 'Sidebar' }),
  notifications: defineMessage({ key: 'shell.notifications', source: 'Notifications' }),
  noNotifications: defineMessage({
    key: 'shell.no_notifications',
    source: 'You are all caught up.',
  }),
  searchEntry: defineMessage({ key: 'shell.search_entry', source: 'Search' }),
  commandPalette: defineMessage({ key: 'shell.command_palette', source: 'Search the dashboard' }),
  commandPlaceholder: defineMessage({
    key: 'shell.command_placeholder',
    source: 'Go to a page…',
  }),
  commandPages: defineMessage({ key: 'shell.command_pages', source: 'Pages' }),
  commandStores: defineMessage({ key: 'shell.command_stores', source: 'Stores' }),
  userMenu: defineMessage({ key: 'shell.user_menu', source: 'Account menu' }),
  accountSettings: defineMessage({ key: 'shell.account_settings', source: 'Account settings' }),
  signOut: defineMessage({ key: 'shell.sign_out', source: 'Sign out' }),
  theme: defineMessage({ key: 'shell.theme', source: 'Theme' }),
  themeSystem: defineMessage({ key: 'shell.theme_system', source: 'System' }),
  themeLight: defineMessage({ key: 'shell.theme_light', source: 'Light' }),
  themeDark: defineMessage({ key: 'shell.theme_dark', source: 'Dark' }),
  signedInAs: defineMessage({ key: 'shell.signed_in_as', source: 'Signed in as {name}' }),
  pages: {
    homeTitle: defineMessage({ key: 'pages.home.title', source: 'Home' }),
    ordersTitle: defineMessage({ key: 'pages.orders.title', source: 'Orders' }),
    draftOrdersTitle: defineMessage({ key: 'pages.draft_orders.title', source: 'Draft orders' }),
    returnsTitle: defineMessage({ key: 'pages.returns.title', source: 'Returns' }),
    upgradeTitle: defineMessage({ key: 'pages.upgrade.title', source: 'Upgrade' }),
    taxesTitle: defineMessage({ key: 'pages.taxes.title', source: 'Taxes' }),
    orgStoresTitle: defineMessage({ key: 'pages.org.stores', source: 'Stores' }),
    noStores: defineMessage({
      key: 'pages.org.no_stores',
      source: 'This organization has no stores you can open.',
    }),
    noAccess: defineMessage({
      key: 'pages.root.no_access',
      source: 'You are not a member of any organization yet.',
    }),
  },
  env: {
    production: defineMessage({ key: 'env.production', source: 'Live' }),
    staging: defineMessage({ key: 'env.staging', source: 'Staging' }),
    development: defineMessage({ key: 'env.development', source: 'Development' }),
    sandbox: defineMessage({ key: 'env.sandbox', source: 'Sandbox' }),
  },
  banner: {
    text: defineMessage({
      key: 'env.banner.text',
      source:
        '{type} environment — test data. Payments are in test mode and messages are delivered only to allow-listed recipients.',
    }),
    sandboxReset: defineMessage({ key: 'env.banner.sandbox_reset', source: 'Data may be reset.' }),
    switchToProduction: defineMessage({
      key: 'env.banner.switch_to_production',
      source: 'Switch to production',
    }),
  },
  errors: {
    forbiddenTitle: defineMessage({
      key: 'errors.forbidden.title',
      source: "You don't have access to {section}",
    }),
    forbiddenBody: defineMessage({
      key: 'errors.forbidden.body',
      source: 'Ask an administrator of this store to grant you the {permission} permission.',
    }),
    copied: defineMessage({ key: 'errors.forbidden.copied', source: 'Request copied.' }),
    copyRequest: defineMessage({ key: 'errors.forbidden.copy_request', source: 'Copy request' }),
    requestText: defineMessage({
      key: 'errors.forbidden.request_text',
      source: 'Please give me access to {section} ({permission}). Page: {url}',
    }),
    notFoundTitle: defineMessage({ key: 'errors.not_found.title', source: 'Page not found' }),
    notFoundBody: defineMessage({
      key: 'errors.not_found.body',
      source:
        "This page doesn't exist in the {environment} environment. It may be in another environment.",
    }),
    notFoundBodyGeneric: defineMessage({
      key: 'errors.not_found.body_generic',
      source: "This page doesn't exist.",
    }),
    goHome: defineMessage({ key: 'errors.go_home', source: 'Go to Home' }),
    serverTitle: defineMessage({ key: 'errors.server.title', source: 'Something went wrong' }),
    serverBody: defineMessage({
      key: 'errors.server.body',
      source: 'The dashboard could not load this page.',
    }),
    requestId: defineMessage({ key: 'errors.server.request_id', source: 'Request ID: {id}' }),
    retry: defineMessage({ key: 'errors.server.retry', source: 'Try again' }),
    partMissing: defineMessage({
      key: 'errors.part_missing',
      source: "Part of this page didn't load.",
    }),
    sessionEnded: defineMessage({
      key: 'errors.session_ended',
      source: 'Your session has ended. Sign in again to continue.',
    }),
    signIn: defineMessage({ key: 'errors.sign_in', source: 'Sign in' }),
    maintenanceTitle: defineMessage({
      key: 'errors.maintenance.title',
      source: 'This environment is unavailable',
    }),
    maintenanceBody: defineMessage({
      key: 'errors.maintenance.body',
      source: 'This environment is currently {status}. Try another environment or come back later.',
    }),
  },
} as const;
