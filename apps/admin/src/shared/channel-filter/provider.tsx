import { createContext, use, useState, type ReactNode } from 'react';
import {
  ALL_CHANNELS,
  channelParam,
  resolveChannelFilter,
  toggleChannel,
  type ChannelScope,
  type FilterChannel,
  type ResolvedChannelFilter,
  type StoredChannelFilter,
} from './logic';

/** Where the selection is kept between visits. F25.5 supplies the `user_preference` adapter. */
export type ChannelFilterStorage = {
  read: (environmentId: string) => StoredChannelFilter;
  write: (environmentId: string, value: StoredChannelFilter) => void;
};

type ChannelFilterValue = {
  channels: FilterChannel[];
  restricted: boolean;
  resolved: ResolvedChannelFilter;
  /** The default `channel` list parameter. */
  param: string | undefined;
  toggle: (slug: string) => void;
  clear: () => void;
  /** Saves this selection for another environment, by slug, before switching to it (F25 12.3). */
  carryTo: (environmentId: string, targetChannels: readonly { slug: string }[]) => void;
};

const ChannelFilterContext = createContext<ChannelFilterValue | null>(null);

type ProviderProps = {
  environmentId: string;
  channels: readonly FilterChannel[];
  scope: ChannelScope;
  storage: ChannelFilterStorage;
  children: ReactNode;
};

/** Owns the selection for one environment; the shell keys it on the environment. */
export function ChannelFilterProvider({
  environmentId,
  channels,
  scope,
  storage,
  children,
}: ProviderProps) {
  const [stored, setStored] = useState(() => storage.read(environmentId));
  const resolved = resolveChannelFilter(stored, channels, scope);

  function commit(next: StoredChannelFilter) {
    setStored(next);
    storage.write(environmentId, next);
  }

  const value: ChannelFilterValue = {
    channels: [...channels],
    restricted: scope.restricted,
    resolved,
    param: channelParam(resolved, scope.restricted),
    toggle: (slug) => {
      commit(toggleChannel(resolved, slug));
    },
    clear: () => {
      if (!scope.restricted) commit(ALL_CHANNELS);
    },
    carryTo: (targetId, targetChannels) => {
      const slugs = resolved.slugs.filter((slug) =>
        targetChannels.some((item) => item.slug === slug),
      );
      const everything = resolved.mode === 'all' || slugs.length === 0;
      storage.write(
        targetId,
        everything ? ALL_CHANNELS : { mode: 'selected', channel_slugs: slugs },
      );
    },
  };
  return <ChannelFilterContext value={value}>{children}</ChannelFilterContext>;
}

/** The filter, or null outside a store shell (lists then use their own props). */
export function useChannelFilter(): ChannelFilterValue | null {
  return use(ChannelFilterContext);
}

const KEY = (environmentId: string) => `commerce.channel_filter.${environmentId}`;

/** Browser storage per environment; a stand-in until `user_preference` (F25.5) lands. */
export const localChannelFilterStorage: ChannelFilterStorage = {
  read: (environmentId) => {
    try {
      const raw = localStorage.getItem(KEY(environmentId));
      const parsed = raw === null ? null : (JSON.parse(raw) as StoredChannelFilter);
      return parsed?.mode === 'selected' && Array.isArray(parsed.channel_slugs)
        ? parsed
        : ALL_CHANNELS;
    } catch {
      return ALL_CHANNELS;
    }
  },
  write: (environmentId, value) => {
    try {
      localStorage.setItem(KEY(environmentId), JSON.stringify(value));
    } catch {
      // Private mode: the selection lasts for the visit.
    }
  },
};
