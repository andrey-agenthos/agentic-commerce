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
  /** The facts F06.2 checks for a `file` value or a rich text image (§5.13.10); null when the asset is not in the environment. */
  lookupFile(assetId: string): Promise<FileAssetInfo | null>;
  /** Registers (or, with null, releases) `asset_usage(attribute_value, file_asset_id)`. */
  recordFileUsage(valueId: string, assetId: string | null): Promise<void>;
  /** Imports a URL into a new asset (F09 upload session). Ready when it is small enough to finish at once. */
  importFromUrl(url: string, maxBytes: number): Promise<UrlImportResult>;
}

export type FileAssetInfo = {
  /** The asset's raw uuid. */
  id: string;
  status: 'ready' | 'processing' | 'failed';
  mimeType: string;
  bytes: number;
  filename: string;
  kind: 'document' | 'image' | 'video' | 'audio' | 'model_3d' | 'other';
  isPrivate: boolean;
};
export type UrlImportResult =
  { status: 'ready'; asset: FileAssetInfo } | { status: 'pending'; sessionId: string };

/**
 * Until F09 is merged nothing can be said about an asset, so file values are refused as not found
 * and swatch images are accepted unverified.
 */
export class UnverifiedAssets implements AttributeAssets {
  lookup(): Promise<SwatchAssetInfo | null> {
    return Promise.resolve({ kind: 'unverified', ready: true });
  }
  recordUsage(): Promise<void> {
    return Promise.resolve();
  }
  lookupFile(): Promise<FileAssetInfo | null> {
    return Promise.resolve(null);
  }
  recordFileUsage(): Promise<void> {
    return Promise.resolve();
  }
  importFromUrl(): Promise<UrlImportResult> {
    return Promise.resolve({ status: 'pending', sessionId: 'unavailable' });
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

/** What validation needs to know about the store: the time zone relative dates are read in (F05 `store_settings`). */
export interface AttributeStoreContext {
  timezone(): Promise<string>;
  now(): Date;
}
/** UTC and the system clock until the settings module offers a read operation. */
export class UtcStoreContext implements AttributeStoreContext {
  timezone(): Promise<string> {
    return Promise.resolve('UTC');
  }
  now(): Date {
    return new Date();
  }
}
export const ATTRIBUTE_STORE_CONTEXT = Symbol('ATTRIBUTE_STORE_CONTEXT');

export type AttributeDependencies = {
  assets: AttributeAssets;
  locales: AttributeLocales;
  groups: AttributeGroups;
  store: AttributeStoreContext;
  audit: AuditWriter;
};
