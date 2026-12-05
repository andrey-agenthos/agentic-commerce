import type { schema } from '@commerce/db';

type DataRetention = schema.DataRetention;

/** What F09 `asset` tells the settings about an asset (BR-F05-06). */
export type AssetInfo = { kind: 'image' | 'document' | 'other' | 'unverified' };

/**
 * F09 supplies the asset lookup and `asset_usage` registration. Until it is merged the stub
 * accepts any well-formed id (`unverified`) and records nothing.
 */
export interface AssetCatalog {
  lookup(assetId: string): Promise<AssetInfo | null>;
  /** Registers (or, with null, releases) the `asset_usage` row of a settings field. */
  recordUsage(field: string, assetId: string | null): Promise<void>;
}
export class UnverifiedAssets implements AssetCatalog {
  lookup(): Promise<AssetInfo | null> {
    return Promise.resolve({ kind: 'unverified' });
  }
  recordUsage(): Promise<void> {
    return Promise.resolve();
  }
}
export const ASSET_CATALOG = Symbol('ASSET_CATALOG');

/** F18 owns `order_number_sequence`; F05 only reads where a sequence stands. */
export interface NumberSequences {
  /** The last value allocated for the key, 0 when the sequence has not started. */
  lastAllocated(key: { kind: string; scopeKey: string; periodKey: string }): Promise<number>;
  /** The highest value allocated for the kind in any scope or period, 0 when none. */
  highestAllocated(kind: string): Promise<number>;
}
export class FreshSequences implements NumberSequences {
  lastAllocated(): Promise<number> {
    return Promise.resolve(0);
  }
  highestAllocated(): Promise<number> {
    return Promise.resolve(0);
  }
}
export const NUMBER_SEQUENCES = Symbol('NUMBER_SEQUENCES');

/** F05.3 `channel`: the code a number format's `{channel_code}` renders. */
export interface ChannelCodes {
  codeOf(channelId: string): Promise<string | null>;
}
export class NoChannelCodes implements ChannelCodes {
  codeOf(): Promise<string | null> {
    return Promise.resolve(null);
  }
}
export const CHANNEL_CODES = Symbol('CHANNEL_CODES');

/** F05.3 `environment_locale`: the source locale shown as `default_locale`. */
export interface EnvironmentLocales {
  defaultLocale(): Promise<string | null>;
  /** Provisioning (§8.1) writes the default locale row in the same transaction. */
  createDefault(locale: string): Promise<void>;
}
export class NoEnvironmentLocales implements EnvironmentLocales {
  defaultLocale(): Promise<string | null> {
    return Promise.resolve(null);
  }
  createDefault(): Promise<void> {
    return Promise.resolve();
  }
}
export const ENVIRONMENT_LOCALES = Symbol('ENVIRONMENT_LOCALES');

/** F03 entitlement maxima for `data_retention` (BR-F05-08). A missing key has no plan maximum. */
export interface RetentionLimits {
  maxima(): Promise<Partial<Record<keyof DataRetention, number>>>;
}
export class UnlimitedRetention implements RetentionLimits {
  maxima(): Promise<Partial<Record<keyof DataRetention, number>>> {
    return Promise.resolve({});
  }
}
export const RETENTION_LIMITS = Symbol('RETENTION_LIMITS');

export type StoreSettingsDependencies = {
  assets: AssetCatalog;
  sequences: NumberSequences;
  channels: ChannelCodes;
  locales: EnvironmentLocales;
  retention: RetentionLimits;
};
export function defaultDependencies(): StoreSettingsDependencies {
  return {
    assets: new UnverifiedAssets(),
    sequences: new FreshSequences(),
    channels: new NoChannelCodes(),
    locales: new NoEnvironmentLocales(),
    retention: new UnlimitedRetention(),
  };
}
