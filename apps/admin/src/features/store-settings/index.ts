// The public surface of the store-settings feature (FE-02): the screens and what routes need.
export { storeSettingsQuery } from './api/queries';
export {
  BrandingPage,
  GeneralPage,
  LegalPage,
  NumberingPage,
  RetentionPage,
} from './pages/settings-pages';
export { settingsMessages } from './lib/messages';
