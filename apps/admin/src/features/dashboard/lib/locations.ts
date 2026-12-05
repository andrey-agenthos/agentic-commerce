import type { SwitchTargets } from '@commerce/contracts';

/** The slugs in a store dashboard URL: `/{org_slug}/{store_slug}/{env_slug}/{section}/…` (F25 8.2). */
export type StoreLocation = { orgSlug: string; storeSlug: string; envSlug: string };

/** First path segments that belong to other route trees (`/o/…` org dashboard, `/account/…`). */
export const RESERVED_ORG_SLUGS: ReadonlySet<string> = new Set(['o', 'account', 'onboarding']);

export function storeHref(location: StoreLocation, rest = ''): string {
  return `/${location.orgSlug}/${location.storeSlug}/${location.envSlug}${rest}`;
}

export function orgHref(orgSlug: string): string {
  return `/o/${orgSlug}`;
}

/** Splits a store dashboard path into its slugs and the section path (`/orders/ord_1`; `''` for Home). */
export function splitStorePath(pathname: string): { location: StoreLocation; rest: string } | null {
  const [orgSlug, storeSlug, envSlug, ...tail] = pathname.split('/').filter((part) => part !== '');
  if (!orgSlug || !storeSlug || !envSlug || RESERVED_ORG_SLUGS.has(orgSlug)) return null;
  return {
    location: { orgSlug, storeSlug, envSlug },
    rest: tail.length === 0 ? '' : `/${tail.join('/')}`,
  };
}

export type ResolvedLocation = {
  organization: SwitchTargets['organizations'][number];
  store: SwitchTargets['stores'][number];
  environment: SwitchTargets['environments'][number];
};

/** Maps URL slugs to ids through the switch targets; null when the user cannot open it. */
export function resolveStoreLocation(
  targets: SwitchTargets,
  location: StoreLocation,
): ResolvedLocation | null {
  const organization = targets.organizations.find((item) => item.slug === location.orgSlug);
  const store = targets.stores.find(
    (item) => item.organization_id === organization?.id && item.slug === location.storeSlug,
  );
  const environment = targets.environments.find(
    (item) => item.store_id === store?.id && item.slug === location.envSlug,
  );
  return organization && store && environment ? { organization, store, environment } : null;
}

/** The environment a store opens in when none is remembered: production, else the first one. */
export function defaultEnvironment(
  targets: SwitchTargets,
  storeId: string,
): SwitchTargets['environments'][number] | undefined {
  const own = targets.environments.filter((environment) => environment.store_id === storeId);
  return own.find((environment) => environment.type === 'production') ?? own[0];
}
