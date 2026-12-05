import type { NavigationSources } from './ports.js';

/**
 * STUBS until the owning slices land (91 rule 3): F03 entitlements, the modules' badge counts, F04
 * app mounts and the F25 `user_preference` for pinned items. Replace the member, not the service.
 */
export const developmentNavigationSources: NavigationSources = {
  hasEntitlement: () => Promise.resolve(true),
  badgeCount: () => Promise.resolve(null),
  appItems: () => Promise.resolve([]),
  pinnedItems: () => Promise.resolve([]),
};
