import type { DashboardContext, SwitchTargets } from '@commerce/contracts';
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
};
