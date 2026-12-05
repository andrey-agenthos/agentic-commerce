// The public surface of the dashboard feature (FE-02): what the shells and routes need.
export { dashboardContextQuery, switchTargetsQuery } from './api/queries';
export { environmentSwitchHref, mapChannelParam } from './lib/environment-switch';
export {
  RESERVED_ORG_SLUGS,
  defaultEnvironment,
  orgHref,
  resolveStoreLocation,
  splitStorePath,
  storeHref,
  type ResolvedLocation,
  type StoreLocation,
} from './lib/locations';
export { pageTitle } from './lib/page-title';
export { ForbiddenError, can } from './lib/permissions';
