export const CHANNEL_COUNTRIES = Symbol('CHANNEL_COUNTRIES');

/**
 * The countries a channel sells to (F05 §5.3 `channel_country`, built by F05.3). Reference data
 * must not read another module's tables, so it asks through this port; until F05.3 binds the real
 * one, every channel is unknown.
 */
export type ChannelCountries = {
  /** Country codes in picker order for a channel (`chn_…` id), or null when it does not exist. */
  byId(publicId: string): Promise<readonly string[] | null>;
  /** The same by slug, for the Storefront `channel` parameter. */
  bySlug(slug: string): Promise<readonly string[] | null>;
};

export class NoChannelCountries implements ChannelCountries {
  byId(): Promise<null> {
    return Promise.resolve(null);
  }
  bySlug(): Promise<null> {
    return Promise.resolve(null);
  }
}
