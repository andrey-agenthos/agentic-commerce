// Server-kept UI preferences of the caller (F25.5, `user_preference`).
export { preferencesQuery, savePreference } from './queries';
export { useNavPreferences, withRecentVisit, type PinnedItem, type RecentItem } from './nav';
export { technicalDetailsQuery, useTechnicalDetails } from './technical-details';
