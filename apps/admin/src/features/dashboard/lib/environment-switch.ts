import type { DashboardContext } from '@commerce/contracts';
import { storeHref, type StoreLocation } from './locations';

type ChannelRef = Pick<DashboardContext['channels'][number], 'id' | 'slug'>;

/**
 * Channel ids differ per environment, so the `channel` list parameter is carried over by channel
 * slug (F25 12.3, AC-F25-03). Channels the target does not have are dropped.
 */
export function mapChannelParam(
  value: string,
  source: readonly ChannelRef[],
  target: readonly ChannelRef[],
): string | null {
  const mapped = value
    .split(',')
    .map((part) => {
      // Ids differ per environment and map through the slug; a slug is already stable.
      const byId = source.find((channel) => channel.id === part)?.slug;
      const slug = byId ?? part;
      const found = target.find((channel) => channel.slug === slug);
      return found === undefined ? undefined : byId === undefined ? found.slug : found.id;
    })
    .filter((id): id is string => id !== undefined);
  return mapped.length > 0 ? mapped.join(',') : null;
}

export type EnvironmentSwitchInput = {
  /** Path of the current page, `/{org}/{store}/{env}/orders`. */
  pathname: string;
  /** Raw query string of the current page, with or without the leading `?`. */
  search: string;
  target: StoreLocation;
  sourceChannels: readonly ChannelRef[];
  targetChannels: readonly ChannelRef[];
  /** True when the target environment serves this section path (`/orders`). */
  hasRoute: (href: string) => boolean;
};

/**
 * Where switching environment goes: the same section with the same list state when the target has
 * it, else Home of the target (F25 12.3). The URL is the whole state, so keeping it is copying it.
 */
export function environmentSwitchHref(input: EnvironmentSwitchInput): string {
  const current = input.pathname.split('/').filter((part) => part !== '');
  const rest = current.length > 3 ? `/${current.slice(3).join('/')}` : '';
  const sameSection = storeHref(input.target, rest);
  if (rest === '' || !input.hasRoute(sameSection)) return storeHref(input.target);

  const params = new URLSearchParams(input.search);
  const channel = params.get('channel');
  if (channel !== null) {
    const mapped = mapChannelParam(channel, input.sourceChannels, input.targetChannels);
    if (mapped === null) params.delete('channel');
    else params.set('channel', mapped);
  }
  const query = params.toString();
  return query === '' ? sameSection : `${sameSection}?${query}`;
}
