/**
 * Ports to modules that are not built yet (91 rule 3). Each default accepts everything and is
 * replaced when the owning slice lands: F05.3 for locales, F09.5 for the usage index.
 */

/** F05.3 `environment_locale`. */
export interface MediaLocales {
  /** The source locale of the environment (BCP-47). */
  defaultLocale(): Promise<string>;
  /** Whether the locale is enabled for the environment. */
  isEnabled(locale: string): Promise<boolean>;
}
export class AnyLocale implements MediaLocales {
  defaultLocale(): Promise<string> {
    return Promise.resolve('en');
  }
  isEnabled(locale: string): Promise<boolean> {
    return Promise.resolve(/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(locale));
  }
}
export const MEDIA_LOCALES = Symbol('MEDIA_LOCALES');

/** F09.5 `asset_usage`: facts about where an asset is referenced. */
export interface MediaUsages {
  /** Entity types of usages that forbid a public asset (BR-F09-11), among the asset's usages. */
  privateOnlyContexts(assetId: string): Promise<string[]>;
}
export class NoUsages implements MediaUsages {
  privateOnlyContexts(): Promise<string[]> {
    return Promise.resolve([]);
  }
}
export const MEDIA_USAGES = Symbol('MEDIA_USAGES');

export type MediaDependencies = {
  locales: MediaLocales;
  usages: MediaUsages;
  now: () => Date;
};
export function defaultMediaDependencies(): MediaDependencies {
  return { locales: new AnyLocale(), usages: new NoUsages(), now: () => new Date() };
}
