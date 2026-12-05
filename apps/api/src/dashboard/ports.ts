import type { DashboardContext, NavBadgeSource, NavItem, SwitchTargets } from '@commerce/contracts';
import type { Principal, ResolvedEnvironment } from '../gateway/ports.js';

export const DASHBOARD_DIRECTORY = Symbol('DASHBOARD_DIRECTORY');

/**
 * Where the dashboard reads organizations, stores, environments, users and settings from.
 * F02 (orgs, stores, environments, channels) and F01 (users) implement it; until they land the
 * development directory serves a fixed demo tenant (91 rule 3).
 */
export type DashboardDirectory = {
  /** Everything of `dashboard.context` except the permissions, which come from the principal. */
  context(input: {
    environment: ResolvedEnvironment;
    principal: Principal;
  }): Promise<Omit<DashboardContext, 'permissions'>>;
  switchTargets(input: { principal: Principal }): Promise<SwitchTargets>;
  /** What `dashboard.navigation` reads from other modules; the development stubs when omitted. */
  navigation?: NavigationSources;
};

/**
 * The data `dashboard.navigation` needs from modules that are not built yet (F25 8.1). Each method
 * is an interface from the spec; `development-navigation-sources.ts` stubs them (91 rule 3).
 */
export type NavigationSources = {
  /** F03 `entitlements.get_effective`: does the organization's plan include the feature key? */
  hasEntitlement(input: { organizationId: string; key: string }): Promise<boolean>;
  /**
   * The owning module's list operation with `count_only=true`, in the caller's channel scope.
   * `null` or 0 shows no chip. Results are cached 60 s by the navigation service.
   */
  badgeCount(input: {
    source: NavBadgeSource;
    environment: ResolvedEnvironment;
    principal: Principal;
  }): Promise<number | null>;
  /** F04 `navigation.<mount>` app items the caller can see, in the section's mount (§12.2). */
  appItems(input: {
    mountKey: string;
    environment: ResolvedEnvironment;
    principal: Principal;
  }): Promise<NavItem[]>;
  /** The caller's `nav.pinned` preference (F25 `user_preference`), shown first (§8.1). */
  pinnedItems(input: {
    environment: ResolvedEnvironment;
    principal: Principal;
  }): Promise<NavItem[]>;
};
