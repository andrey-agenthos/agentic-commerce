import { defineMessage, type MessageDescriptor } from '../../shared/i18n';

const message = (key: string, source: string): MessageDescriptor => defineMessage({ key, source });

/** The personal account (`/account`, F25 12.1; content by F01). */
export const accountMessages = {
  title: message('account.title', 'Account'),
  navLabel: message('account.nav', 'Account sections'),
  back: message('account.back', 'Back to the dashboard'),
  sections: {
    profile: message('account.profile', 'Profile'),
    security: message('account.security', 'Security'),
    sessions: message('account.sessions', 'Sessions'),
    tokens: message('account.tokens', 'Personal access tokens'),
    notifications: message('account.notifications', 'Notifications'),
    organizations: message('account.organizations', 'Organizations'),
    appearance: message('account.appearance', 'Appearance'),
  },
  placeholder: message('account.placeholder', 'This screen is built by {owner}.'),
  organizations: {
    open: message('account.organizations_open', 'Open {name}'),
    suspended: message('account.organizations_suspended', 'Suspended'),
    empty: message('account.organizations_empty', 'You are not in an organization yet.'),
  },
  notificationsBody: message(
    'account.notifications_body',
    'Staff alerts are set per environment. Choose where to change them.',
  ),
  notificationsEnvironment: message('account.notifications_environment', '{store} · {environment}'),
  appearance: {
    theme: message('account.appearance_theme', 'Theme'),
    system: message('account.appearance_system', 'System'),
    light: message('account.appearance_light', 'Light'),
    dark: message('account.appearance_dark', 'Dark'),
  },
} as const;
