// The public surface of the navigation feature (FE-02).
export { navigationQuery } from './api/queries';
export { NavSidebar } from './components/nav-sidebar';
export { RelatedPagesProvider } from './components/related-pages';
export { PinnedNav } from './components/pinned-nav';
export { SettingsHubPage } from './pages/settings-hub-page';
export { SETTINGS_GROUPS } from './lib/settings-groups';
export { settingsDescriptionMessages, settingsHubMessages } from './lib/settings-hub-messages';
export { navItemMessages, navSectionMessages, navUiMessages } from './messages';
export { activeItemKey, navItemHref } from './lib/nav-links';
export { navTargets, type NavTarget } from './lib/nav-targets';
