import type { AuditWriter } from '../audit/ports.js';

/** What F09 `asset` tells F06 about an asset used as a swatch image (§5.13.3). */
export type SwatchAssetInfo = { kind: 'image' | 'other' | 'unverified'; ready: boolean };

/**
 * F09 supplies the lookup and `asset_usage` registration. Until it is merged the stub accepts
 * any well-formed id (`unverified`, ready) and records nothing.
 */
export interface AttributeAssets {
  lookup(assetId: string): Promise<SwatchAssetInfo | null>;
  /** Registers (or, with null, releases) `asset_usage(attribute_value, swatch_asset_id)`. */
  recordUsage(valueId: string, assetId: string | null): Promise<void>;
}
export class UnverifiedAssets implements AttributeAssets {
  lookup(): Promise<SwatchAssetInfo | null> {
    return Promise.resolve({ kind: 'unverified', ready: true });
  }
  recordUsage(): Promise<void> {
    return Promise.resolve();
  }
}
export const ATTRIBUTE_ASSETS = Symbol('ATTRIBUTE_ASSETS');

/** F05.7 `environment_locale`: translations are accepted for enabled locales only. */
export interface AttributeLocales {
  isEnabled(locale: string): Promise<boolean>;
}
/** Accepts any well-formed BCP-47 tag until F05.7 lands. */
export class AnyLocale implements AttributeLocales {
  isEnabled(locale: string): Promise<boolean> {
    return Promise.resolve(/^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})*$/.test(locale));
  }
}
export const ATTRIBUTE_LOCALES = Symbol('ATTRIBUTE_LOCALES');

export type GroupInfo = { id: string; slug: string; name: string };
/** F06.4 `attribute_group`: the default group of an attribute. */
export interface AttributeGroups {
  /** The groups among `ids` that exist, keyed by id. */
  lookup(ids: readonly string[]): Promise<Map<string, GroupInfo>>;
}
/** No groups exist before F06.4. */
export class NoGroups implements AttributeGroups {
  lookup(): Promise<Map<string, GroupInfo>> {
    return Promise.resolve(new Map<string, GroupInfo>());
  }
}
export const ATTRIBUTE_GROUPS = Symbol('ATTRIBUTE_GROUPS');

export type AttributeDependencies = {
  assets: AttributeAssets;
  locales: AttributeLocales;
  groups: AttributeGroups;
  audit: AuditWriter;
};
