/** The channel filter of the header (F25 12.3): which channels lists and widgets default to. */

export type FilterChannel = {
  id: string;
  slug: string;
  code: string;
  name: string;
  currency: string;
  color: string;
  status: 'active' | 'inactive';
};

/** What is persisted per user and environment (`context.channel_filter`, F25 §5.2). Slugs, so it survives a switch of environment. */
export type StoredChannelFilter = { mode: 'all' | 'selected'; channel_slugs: string[] };

export const ALL_CHANNELS: StoredChannelFilter = { mode: 'all', channel_slugs: [] };

export type ChannelScope = { restricted: boolean; channel_ids: readonly string[] };

export type ResolvedChannelFilter = {
  mode: 'all' | 'selected';
  /** Slugs the filter selects; for "all" these are all the channels the user may see. */
  slugs: string[];
  /** The channels the user may see, in display order. */
  allowed: FilterChannel[];
};

/**
 * Applies the rules of F25 §10: unknown or (for a restricted user) unassigned channels are
 * dropped silently, and an empty selection falls back to "all (allowed) channels" (BR-F25-03).
 */
export function resolveChannelFilter(
  stored: StoredChannelFilter,
  channels: readonly FilterChannel[],
  scope: ChannelScope,
): ResolvedChannelFilter {
  const allowed = scope.restricted
    ? channels.filter((channel) => scope.channel_ids.includes(channel.id))
    : [...channels];
  const known = new Set(allowed.map((channel) => channel.slug));
  const chosen = stored.channel_slugs.filter((slug) => known.has(slug));
  if (stored.mode === 'selected' && chosen.length > 0 && !scope.restricted) {
    return { mode: 'selected', slugs: chosen, allowed };
  }
  // A restricted user with one allowed channel is "selected" on it; with several, "all" of them.
  if (scope.restricted && chosen.length > 0 && chosen.length < allowed.length) {
    return { mode: 'selected', slugs: chosen, allowed };
  }
  return { mode: 'all', slugs: allowed.map((channel) => channel.slug), allowed };
}

/**
 * The `channel` parameter lists send by default. An unrestricted user on "all" sends none; a
 * restricted user always sends their channels, so the request never asks for more (AC-F25-04).
 */
export function channelParam(
  resolved: ResolvedChannelFilter,
  restricted: boolean,
): string | undefined {
  if (resolved.mode === 'all' && !restricted) return undefined;
  return resolved.slugs.length === 0 ? undefined : resolved.slugs.join(',');
}

/** Toggles one channel in a selection; returns the new stored filter ("all" when nothing is left or everything is chosen). */
export function toggleChannel(current: ResolvedChannelFilter, slug: string): StoredChannelFilter {
  const chosen =
    current.mode === 'all'
      ? [slug]
      : current.slugs.includes(slug)
        ? current.slugs.filter((item) => item !== slug)
        : [...current.slugs, slug];
  // Selecting none is impossible for a restricted user, and means "all" for everyone else.
  if (chosen.length === 0 || chosen.length === current.allowed.length) return ALL_CHANNELS;
  return { mode: 'selected', channel_slugs: chosen };
}
