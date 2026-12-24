import {
  STORE_NAVIGATION,
  evaluatePermissionExpression,
  type Navigation,
  type NavItem,
  type NavNodeDefinition,
  type NavSection,
  type NavSectionDefinition,
} from '@commerce/contracts';
import type { Principal, ResolvedEnvironment } from '../gateway/ports.js';
import type { NavigationSources } from './ports.js';

const BADGE_CAP = 99;
export const BADGE_TTL_MS = 60_000;

type Options = {
  sources: NavigationSources;
  definition?: readonly NavSectionDefinition[];
  /** Injectable for tests. */
  now?: () => number;
  badgeTtlMs?: number;
};

type Caller = { environment: ResolvedEnvironment; principal: Principal };

/** F25 §8.1: the navigation tree for one user in one environment. */
export function createNavigationService({
  sources,
  definition = STORE_NAVIGATION,
  now = Date.now,
  badgeTtlMs = BADGE_TTL_MS,
}: Options): { resolve(caller: Caller): Promise<Navigation> } {
  // Badge counts are cached per (source, environment, user) for 60 s (§8.1, §13).
  const badgeCache = new Map<string, { at: number; count: number | null }>();

  async function badge(source: NonNullable<NavNodeDefinition['badgeSource']>, caller: Caller) {
    const key = `${source}|${caller.environment.id}|${caller.principal.actor.id ?? ''}`;
    const hit = badgeCache.get(key);
    if (hit && now() - hit.at < badgeTtlMs) return hit.count;
    const count = await sources.badgeCount({ source, ...caller });
    badgeCache.set(key, { at: now(), count });
    return count;
  }

  async function resolveNode(
    item: NavNodeDefinition,
    caller: Caller,
    entitled: ReadonlyMap<string, boolean>,
  ): Promise<NavItem | null> {
    if (item.planned) return null;
    if (!evaluatePermissionExpression(item.visibleIf, caller.principal.permissions)) return null;
    const count = item.badgeSource ? await badge(item.badgeSource, caller) : null;
    const children = (
      await Promise.all((item.children ?? []).map((child) => resolveNode(child, caller, entitled)))
    ).filter((child) => child !== null);
    return {
      key: item.key,
      label_key: item.labelKey,
      label: null,
      route: item.route,
      icon: item.icon ?? null,
      badge:
        count && count > 0
          ? { count: Math.min(count, BADGE_CAP), capped: count > BADGE_CAP }
          : null,
      upsell: item.planFeature !== undefined && entitled.get(item.planFeature) === false,
      plan_feature: item.planFeature ?? null,
      children,
    };
  }

  return {
    async resolve(caller) {
      const features = new Set<string>();
      const collect = (nodes: readonly NavNodeDefinition[]) => {
        for (const item of nodes) {
          if (item.planFeature) features.add(item.planFeature);
          collect(item.children ?? []);
        }
      };
      for (const entry of definition) collect(entry.items);
      const entitled = new Map(
        await Promise.all(
          [...features].map(
            async (key) =>
              [
                key,
                await sources.hasEntitlement({
                  organizationId: caller.environment.organizationId,
                  key,
                }),
              ] as const,
          ),
        ),
      );

      const sections = await Promise.all(
        definition.map(async (entry): Promise<NavSection | null> => {
          const own = (
            await Promise.all(entry.items.map((item) => resolveNode(item, caller, entitled)))
          ).filter((item) => item !== null);
          const apps = entry.mountKey
            ? await sources.appItems({ mountKey: entry.mountKey, ...caller })
            : [];
          const items = [...own, ...apps];
          return items.length === 0 ? null : { key: entry.key, label_key: entry.labelKey, items };
        }),
      );

      const pinned = await sources.pinnedItems(caller);
      const resolved = sections.filter((entry) => entry !== null);
      return {
        sections:
          pinned.length === 0
            ? resolved
            : [
                { key: 'pinned', label_key: 'shell.nav.section_pinned', items: pinned },
                ...resolved,
              ],
      };
    },
  };
}
