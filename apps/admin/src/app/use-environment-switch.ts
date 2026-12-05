import type { SwitchTargets } from '@commerce/contracts';
import { useLocation, useRouter } from '@tanstack/react-router';
import { useChannelFilter } from '../shared/channel-filter';
import {
  dashboardContextQuery,
  environmentSwitchHref,
  storeHref,
  type StoreLocation,
} from '../features/dashboard';

type SwitchInput = {
  /** The channels of the page being left; their slugs map the `channel` list state. */
  sourceChannels: { id: string; slug: string }[];
  target: StoreLocation & { environmentId: SwitchTargets['environments'][number]['id'] };
};

/**
 * Switching environment keeps the section and its list state when the target has the section
 * (AC-F25-03). The target's channels are fetched first because channel ids differ per environment.
 */
export function useEnvironmentSwitch(): (input: SwitchInput) => Promise<void> {
  const router = useRouter();
  const location = useLocation();
  const channelFilter = useChannelFilter();

  return async function switchEnvironment({ sourceChannels, target }) {
    const { queryClient, api } = router.options.context;
    let href = storeHref(target);
    try {
      const targetContext = await queryClient.query(
        dashboardContextQuery(api, target.environmentId),
      );
      channelFilter?.carryTo(target.environmentId, targetContext.channels);
      href = environmentSwitchHref({
        pathname: location.pathname,
        search: location.searchStr,
        target,
        sourceChannels,
        targetChannels: targetContext.channels,
        hasRoute: (candidate) => isKnownRoute(router, candidate),
      });
    } catch {
      // The target may not be openable; its own page explains why.
    }
    await router.navigate({ href });
  };
}

type RouterLike = Pick<ReturnType<typeof useRouter>, 'matchRoutes'>;

/** A path is known when it resolves to a real route and not to a splat (404). */
function isKnownRoute(router: RouterLike, href: string): boolean {
  const [pathname = ''] = href.split('?');
  const matches = router.matchRoutes(pathname, {});
  const last = matches.at(-1);
  return last !== undefined && last.status !== 'notFound' && !last.routeId.endsWith('/$');
}
